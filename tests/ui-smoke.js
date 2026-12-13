async function runLibraryUiSmoke(plugin, doc) {
  const results = [];
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const notes = [42, 43].map(id => ({
    notePath: null,
    fm: { bgm_id: id, title: `测试动画 ${id}`, original_title: "Test anime", status: "在看", score: 7,
      watched_episodes: 1, episodes_total: 2, sync_state: "已同步", rss_enabled: false }
  }));
  const data = new Map(notes.map(note => [note.fm.bgm_id, {
    note,
    collection: { subject_id: note.fm.bgm_id, type: 3, rate: 7, ep_status: 1 },
    episodes: [
      { type: 2, episode: { id: note.fm.bgm_id * 100 + 1, type: 0, sort: 1, name: "第一话" } },
      { type: 0, episode: { id: note.fm.bgm_id * 100 + 2, type: 0, sort: 2, name: "第二话" } }
    ]
  }]));
  const detail = id => {
    const item = data.get(id);
    return { ...item, snapshot: plugin.core.snapshot(item.collection, item.episodes) };
  };
  const actions = [];
  const notifications = [];
  const conflictRequests = [];
  let fail = false, gate = null;
  const fake = {
    notify: (text, error) => notifications.push({ text, error }),
    core: plugin.core, panels: new Set(), busy: false,
    notes: async () => notes,
    loadSubjectDetail: async id => detail(id),
    applyBangumiAction: async (id, action, expected) => {
      actions.push({ id, action, expected });
      if (gate) await gate;
      if (fail) throw new plugin.core.LibraryError("模拟写入失败");
      plugin.core.planImmediateAction(detail(id).snapshot, action, expected);
      const value = data.get(id);
      if (action.kind === "status") {
        value.collection.type = plugin.core.TYPES[action.value];
        value.note.fm.status = action.value;
      } else if (action.kind === "book") {
        value.collection[plugin.core.BOOK_FIELDS[action.field]] = action.value;
        value.note.fm[action.field] = action.value;
      } else {
        value.episodes.find(row => row.episode.id === action.id).type = action.value;
        value.collection.ep_status = value.episodes.filter(row => row.type === 2).length;
        value.note.fm.watched_episodes = value.collection.ep_status;
      }
      return detail(id);
    },
    run: async fn => fn(),
    openGuide() {},
    resolveConflict: async id => { conflictRequests.push(id); },
    app: { workspace: { openLinkText() {} }, setting: { open() {}, openTabById() {} } },
    manifest: { id: "media-library" }
  };
  const cleanup = [], root = doc.createElement("div");
  doc.body.append(root);
  const chooseEpisode = (id, value) => {
    root.querySelector(`[data-episode-id="${id}"]`).dispatchEvent(new doc.defaultView.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    doc.querySelector(`.ml-episode-popover [data-episode-action="${value}"]`).click();
  };
  const panel = new plugin.ui.LibraryPanel(fake, root, { register: fn => cleanup.push(fn) });
  try {
    await panel.mount();
    assert(root.querySelectorAll(".ml-subject-row").length === 2, "动画列表未渲染");
    const input = root.querySelector(".ml-search");
    input.value = "不存在";
    input.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
    assert(root.querySelectorAll(".ml-subject-row").length === 0, "搜索未筛选列表");
    results.push("列表与搜索");

    await panel.select(42);
    assert(root.querySelectorAll(".ml-collection-button").length === 5, "五种收藏状态未呈现");
    assert(actions.length === 0, "打开页面不应触发写入");
    results.push("只读打开详情");

    assert(!root.textContent.includes("表格视图"), "仍有已停用的 Base 入口");
    assert(!/感想|本地媒体|百度|订阅/.test(root.textContent), "看板仍包含当前阶段之外的入口");
    assert(fake.currentSubjectId === 42, "当前条目未关联");
    results.push("看板只显示 Bangumi 收藏与进度，不创建条目文件");
    notes[0].fm.sync_state = "冲突"; panel.renderDetail();
    [...root.querySelectorAll("button")].find(b => b.textContent === "解决同步冲突").click(); await tick();
    assert(conflictRequests[0] === 42, "冲突入口未传当前条目 ID");
    notes[0].fm.sync_state = "已同步"; panel.renderDetail();
    results.push("冲突处理不依赖条目笔记");

    let episode = root.querySelector('[data-episode-id="4202"]');
    chooseEpisode(4202, 2); await tick();
    assert(actions.length === 1 && actions[0].action.value === 2 && actions[0].action.id === 4202, "标记看过绑定错误");
    assert(root.querySelector('[data-episode-id="4202"]').getAttribute("aria-pressed") === "true", "成功后未显示看过");
    chooseEpisode(4202, 0); await tick();
    assert(actions.length === 2 && actions[1].action.value === 0, "取消看过绑定错误");
    assert(root.querySelector('[data-episode-id="4202"]').getAttribute("aria-pressed") === "false", "取消后状态未更新");
    results.push("章节菜单选择看过与撤销");

    const collect = [...root.querySelectorAll(".ml-collection-button")].find(b => b.textContent === "看过");
    collect.click(); await tick();
    assert(actions[2].action.kind === "status" && actions[2].action.value === "已看", "整部状态绑定错误");
    assert(root.querySelector(".ml-collection-button.is-current").textContent === "看过", "收藏状态未更新");
    results.push("整部状态直接同步");

    fail = true;
    chooseEpisode(4202, 2); await tick();
    assert(notifications.at(-1).error && notifications.at(-1).text.includes("模拟写入失败"), "未展示临时失败反馈");
    assert(root.querySelector('[data-episode-id="4202"]').getAttribute("aria-pressed") === "false", "失败后显示了虚假成功");
    results.push("失败保持原状态");
    fail = false;

    let release;
    gate = new Promise(resolve => { release = resolve; });
    episode = root.querySelector('[data-episode-id="4202"]');
    const before = actions.length;
    episode.dispatchEvent(new doc.defaultView.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const actionButton = doc.querySelector('.ml-episode-popover [data-episode-action="2"]');
    actionButton.click(); actionButton.click();
    assert(episode.disabled, "写入中按钮未禁用");
    assert(actions.length === before + 1, "快速重复点击触发多次写入");
    release(); gate = null; await tick();
    results.push("防止重复点击");

    let resolveOld;
    fake.loadSubjectDetail = id => id === 42 ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve(detail(id));
    const old = panel.select(42);
    await panel.select(43);
    resolveOld(detail(42)); await old;
    assert(panel.selectedId === 43 && panel.detail.note.fm.bgm_id === 43, "旧请求覆盖了新页面");
    results.push("页面切换竞态");

    data.get(43).collection.type = 1;
    data.get(43).note.fm.status = "想看";
    await panel.refresh(43, detail(43));
    await panel.refresh(42, detail(42));
    await new Promise(resolve => setTimeout(resolve, 150));
    assert(root.querySelector(".ml-collection-button.is-current").textContent === "想看", "其他条目的通知丢失了当前详情更新");
    data.get(43).note.fm.sync_state = "待回写";
    await panel.refresh(43, { note: data.get(43).note });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert(root.querySelector(".ml-pending-note").textContent.includes("待回写"), "本地保存未刷新待回写提示");
    results.push("连续同步通知与本地保存");

    for (const [id, type] of [[44, 1], [45, 3], [46, 4], [47, 6]]) {
      const meta = plugin.core.mediaInfo(type);
      const note = { file: { path: `memory-${id}.md` }, fm: {
        bgm_id: id, subject_type: type, media_type: meta.key, title: `测试${meta.label}`, status: meta.statuses[2],
        score: 7, watched_episodes: 0, episodes_total: 2, volumes_total: 3, chapters_read: 10, volumes_read: 1, sync_state: "已同步"
      } };
      notes.push(note);
      data.set(id, { note, collection: { subject_id: id, subject_type: type, type: 3, rate: 7, ep_status: type === 1 ? 10 : 0, vol_status: 1 },
        episodes: meta.progress === "episodes" ? [{ type: 0, episode: { id: id * 100 + 1, type: 0, sort: 1, name: "第一章" } }] : undefined });
    }
    fake.loadSubjectDetail = async id => detail(id);
    panel.showList();
    const typeSelect = root.querySelector(".ml-type-select"); typeSelect.value = "1"; typeSelect.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true }));
    assert(root.querySelectorAll(".ml-subject-row").length === 1, "书籍分类没有独立筛选");
    assert(root.querySelector(".ml-status-filters").textContent.includes("在读"), "书籍分类缺少在读状态");
    assert(root.querySelector(".ml-filter.is-active").textContent.includes("全部"), "切换类型后未展示该类型全部收藏");
    results.push("全类型导航与分类状态");

    await panel.select(44);
    assert(root.querySelectorAll(".ml-episode").length === 0, "书籍错误展示章节勾选");
    assert(root.querySelectorAll("[data-book-field]").length === 2, "书籍计数未显示");
    root.querySelector('[aria-label="已读话数+1"]').click(); await tick();
    assert(data.get(44).collection.ep_status === 11, "书籍加一未提交");
    assert(data.get(44).collection.vol_status === 1, "书籍话数修改影响了卷数");
    const volume = root.querySelector('[data-book-field="volumes_read"]');
    volume.value = "0"; volume.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
    root.querySelector('[aria-label="已读卷数保存"]').click(); await tick();
    assert(data.get(44).collection.vol_status === 0, "书籍卷数清零未提交");
    const beforeInvalid = actions.length;
    root.querySelector('[data-book-field="chapters_read"]').value = "-1";
    root.querySelector('[aria-label="已读话数保存"]').click(); await tick();
    assert(actions.length === beforeInvalid, "书籍负数触发写入");
    assert(notifications.at(-1).error, "非法输入未反馈");
    results.push("书籍话数卷数编辑与校验");

    await panel.select(44);
    fail = true;
    root.querySelector('[aria-label="已读话数+1"]').click(); await tick();
    assert(data.get(44).collection.ep_status === 11, "书籍写入失败仍修改进度");
    assert(root.querySelector(".ml-progress-summary").textContent.includes("11"), "书籍失败后展示了虚假成功");
    fail = false;
    results.push("书籍失败反馈");

    await panel.select(45);
    assert(root.querySelector(".ml-subject-tabs").textContent.includes("曲目进度"), "音乐未使用曲目面板");
    chooseEpisode(4501, 2); await tick();
    assert(data.get(45).episodes[0].type === 2 && root.querySelector('[data-episode-id="4501"]').getAttribute("aria-pressed") === "true", "音乐听过未同步");
    chooseEpisode(4501, 0); await tick();
    assert(data.get(45).episodes[0].type === 0, "音乐取消未同步");
    results.push("音乐曲目与取消");

    await panel.select(46);
    assert(root.querySelectorAll(".ml-episode,[data-book-field]").length === 0, "游戏出现不支持的进度编辑");
    [...root.querySelectorAll(".ml-collection-button")].find(b => b.textContent === "玩过").click(); await tick();
    assert(data.get(46).collection.type === 2, "游戏玩过未同步");
    assert(!root.textContent.includes("编辑这部动画的订阅"), "游戏错误提供动画订阅");
    results.push("游戏收藏与能力边界");

    await panel.select(47);
    chooseEpisode(4701, 2); await tick();
    assert(data.get(47).episodes[0].type === 2, "三次元章节未同步");
    results.push("三次元章节");

    let ready, selected = null;
    const view = { ready: new Promise(resolve => { ready = resolve; }), panel: { select: async id => { selected = id; } } };
    const opening = plugin.ui.LibraryView.prototype.showSubject.call(view, 44);
    await Promise.resolve();
    assert(selected === null, "视图初始化完成前就切换了条目");
    ready(); await opening;
    assert(selected === 44, "初始化完成后没有打开目标条目");
    results.push("首次打开视图的初始化顺序");
    return { passed: results.length, cases: results, realNetworkWrites: 0 };
  } finally {
    for (const fn of cleanup) fn();
    root.remove();
  }
}
