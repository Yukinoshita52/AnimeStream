async function runEpisodeMenuUiSmoke(plugin, doc) {
  const results = [], notices = [], writes = [], root = doc.createElement("div"), C = plugin.core;
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms || 0));
  const note = { fm: { bgm_id: 42, title: "章节菜单演示", subject_type: 2, status: "在看", score: 7, episodes_total: 3 } };
  const episodes = [
    { type: 2, episode: { id: 11, sort: 14, type: 0, name: "Watched", name_cn: "已看章节", airdate: "2026-10-01", duration: "00:23:50" } },
    { type: 0, episode: { id: 12, sort: 15, type: 0, name: "Next", name_cn: "下一话", airdate: "2026-10-08", duration: "00:23:50" } },
    { type: 1, episode: { id: 13, sort: 16, type: 0, name: "Later" } },
    { type: 0, episode: { id: 14, sort: 13.5, type: 1, name: "Special" } }
  ];
  const detail = () => ({ note, episodes, collection: { ep_status: episodes.filter(r => r.type === 2).length }, snapshot: C.snapshot({ type: 3, rate: 7, subject_type: 2 }, episodes) });
  let gate = null, fail = false;
  const fake = { core: C, panels: new Set(), busy: false, notes: async () => [note], loadSubjectDetail: async () => detail(),
    notify: (text, error) => notices.push({ text, error }),
    applyBangumiAction: async (id, action, expected) => {
      writes.push({ id, action, expected });
      if (gate) await gate;
      if (fail) throw new C.LibraryError("模拟失败");
      const plan = C.planImmediateAction(detail().snapshot, action, expected, episodes);
      for (const change of plan.episodeChanges) episodes.find(r => r.episode.id === change.id).type = change.type;
      return detail();
    }
  };
  root.classList.add("ml-library-view"); root.style.cssText = "position:fixed;left:10px;top:10px;width:1000px;height:700px;z-index:9000"; doc.body.append(root);
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  const open = id => {
    if (!root.querySelector(`[data-episode-id="${id}"]`)) root.querySelector(`[data-episode-group="${episodes.find(row => row.episode.id === id).episode.type}"]`).click();
    root.querySelector(`[data-episode-id="${id}"]`).dispatchEvent(new doc.defaultView.MouseEvent("contextmenu", { bubbles: true, cancelable: true })); return doc.querySelector(".ml-episode-popover");
  };
  const choose = async (id, value) => { open(id).querySelector(`[data-episode-action="${value}"]`).click(); await tick(); };
  try {
    await panel.mount(); await panel.select(42);
    assert(!root.querySelector(".ml-top-actions,.ml-notice,.ml-episode-tip,.ml-detail-footnote,.ml-episode-info"), "仍保留已删除按钮或提示");
    const refresh = root.querySelector(".ml-detail-refresh");
    assert(refresh.textContent === "" && refresh.querySelector("svg") && refresh.getAttribute("aria-label") === "刷新这个条目", "刷新未用可访问图标");
    results.push("顶部操作移除、临时通知无占位、刷新图标及多余提示清理");
    const trigger = root.querySelector('[data-episode-id="12"]');
    trigger.dispatchEvent(new doc.defaultView.MouseEvent("mouseenter")); await tick(140);
    assert(!doc.querySelector(".ml-episode-popover"), "悬停不应弹出菜单");
    const pop = open(12);
    assert(pop && writes.length === 0 && pop.textContent.includes("下一话") && pop.textContent.includes("2026-10-08") && pop.textContent.includes("00:23:50"), "右键菜单未只读展示资料");
    assert([...pop.querySelectorAll(".ml-episode-menu-action")].map(b => b.textContent).join() === "看过,看到,想看,抛弃", "未看菜单选项错误");
    const rect = pop.getBoundingClientRect(); assert(rect.top >= 8 && rect.left >= 8 && rect.right <= doc.defaultView.innerWidth && rect.bottom <= doc.defaultView.innerHeight, "菜单超出视口");
    results.push("悬停不弹菜单，右键菜单展示章节资料、四种操作与视口定位");
    doc.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    root.querySelector('[data-episode-id="12"]').click(); await tick();
    assert(episodes[1].type === 2 && writes.at(-1).action.value === 2 && !doc.querySelector(".ml-episode-popover"), "单击未直接标记看过");
    const writesBeforeUndo = writes.length; root.querySelector('[data-episode-id="12"]').click(); await tick();
    const undoMenu = doc.querySelector(".ml-episode-popover");
    assert(writes.length === writesBeforeUndo && episodes[1].type === 2 && undoMenu?.querySelector('[data-episode-action="0"]'), "单击已看章节不应直接撤销，应打开含撤销的菜单");
    assert(doc.activeElement?.classList.contains("ml-episode-menu-close"), "单击已看章节后焦点不应落在写入按钮上");
    for (let i = 0; i < 6; i++) { doc.activeElement.click(); await tick(); }
    assert(writes.length === writesBeforeUndo && episodes[1].type === 2, "模拟按住 Enter 连续触发时产生了写入");
    if (doc.querySelector(".ml-episode-popover")) doc.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    root.querySelector('[data-episode-id="12"]').click(); await tick();
    doc.querySelector('.ml-episode-popover [data-episode-action="0"]').click(); await tick();
    assert(episodes[1].type === 0 && writes.at(-1).action.value === 0, "菜单撤销未同步");
    const beforeClose = writes.length; open(12); root.querySelector('[data-episode-id="12"]').click(); await tick();
    assert(!doc.querySelector(".ml-episode-popover") && writes.length === beforeClose, "菜单打开时单击同一格误写入");
    open(12); const other = root.querySelector('[data-episode-id="11"]');
    other.dispatchEvent(new doc.defaultView.PointerEvent("pointerdown", { bubbles: true })); other.click(); await tick();
    assert(!doc.querySelector(".ml-episode-popover") && writes.length === beforeClose, "菜单打开时点击其他格误写入");
    const watchedMenu = open(12); watchedMenu.querySelector('[data-episode-action]:not(:disabled)').dispatchEvent(new doc.defaultView.MouseEvent("click", { bubbles: true, detail: 2 })); await tick();
    assert(writes.length === beforeClose, "双击的第二下落在菜单按钮上时误写入");
    doc.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    root.querySelector('[data-episode-id="12"]').dispatchEvent(new doc.defaultView.MouseEvent("click", { bubbles: true, ctrlKey: true })); await tick();
    assert(writes.length === beforeClose, "Ctrl+单击误写入");
    results.push("单击未看章节直接标记看过，单击已看章节只打开菜单、撤销需明确选择；菜单打开时单击只关闭菜单，Ctrl+单击不写入");
    const plainApply = fake.applyBangumiAction;
    fake.applyBangumiAction = async (...args) => { const result = await plainApply(...args); for (const p of fake.panels) p.refresh(args[0], result); return result; };
    for (const run of [() => root.querySelector('[data-episode-id="12"]').click(), () => open(12).querySelector('[data-episode-action]:not(:disabled)').click()]) {
      const before = writes.length; root.querySelector('[data-episode-id="12"]').focus(); run(); await tick(250);
      assert(writes.length === before + 1, "焦点测试未触发写入");
      assert(doc.activeElement?.dataset?.episodeId === "12", "写入并刷新后键盘焦点丢失");
    }
    fake.applyBangumiAction = plainApply;
    if (episodes[1].type !== 2) await choose(12, 2);
    await choose(12, 0); assert(episodes[1].type === 0, "焦点测试后未还原章节状态");
    results.push("单击或菜单写入后，经过面板刷新仍把焦点还给章节格");
    await choose(12, 1); assert(episodes[1].type === 1, "想看未同步");
    await choose(12, 3); assert(episodes[1].type === 3, "抛弃未同步");
    await choose(12, 2); assert(episodes[1].type === 2, "看过未同步");
    assert(!notices.length && !root.querySelector(".ml-notice"), "成功操作不应弹出提示或横幅");
    results.push("想看、抛弃、看过实际传入状态，成功时不打扰");
    const watched = open(12);
    assert(watched.querySelector('[data-episode-action="0"]') && watched.querySelector('[data-episode-action="2"]').disabled && !watched.querySelector('[data-episode-action="until"]'), "已看菜单未提供撤销");
    await choose(12, 0); assert(episodes[1].type === 0 && episodes[0].type === 2, "撤销误改其他章节");
    results.push("已看菜单的撤销、当前状态高亮且不可重复提交");
    await choose(13, "until");
    assert(writes.at(-1).action.kind === "episode_until" && episodes.slice(0, 3).every(r => r.type === 2) && episodes[3].type === 0, "看到范围或特别篇处理错误");
    assert(!open(14).querySelector('[data-episode-action="until"]'), "特别篇可误操作整段看到");
    results.push("看到批量标记本篇，特别篇不参与且没有范围按钮");
    doc.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert(!doc.querySelector(".ml-episode-popover") && doc.activeElement.dataset.episodeId === "14", "Escape 未关闭并恢复焦点");
    root.querySelector('[data-episode-group="0"]').click();
    root.querySelector('[data-episode-id="12"]').dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert(doc.activeElement.classList.contains("ml-episode-menu-action"), "键盘无法打开菜单并选择");
    doc.dispatchEvent(new doc.defaultView.PointerEvent("pointerdown", { bubbles: true })); assert(!doc.querySelector(".ml-episode-popover"), "点击外部未关闭");
    results.push("键盘打开、Escape 恢复焦点、点击外部关闭");
    let release; gate = new Promise(resolve => release = resolve);
    const action = open(12).querySelector('[data-episode-action="0"]'), count = writes.length;
    action.click(); action.click(); assert(writes.length === count + 1 && panel.pending, "重复点击触发多次写入");
    assert(root.querySelector('[data-episode-id="12"]').disabled, "操作中章节未禁用");
    assert(root.querySelector(".ml-detail-refresh").disabled, "同步中仍可触发并发条目刷新");
    release(); gate = null; await tick();
    fail = true; await choose(12, 2); fail = false;
    assert(episodes[1].type === 0 && notices.at(-1).error && notices.at(-1).text.includes("模拟失败"), "失败错误更新状态或未通知");
    results.push("同步防重复、失败保留状态并发送临时错误通知");
    open(12); panel.showList(); assert(!doc.querySelector(".ml-episode-popover"), "切换列表后残留浮层");
    await panel.select(42); open(12); panel.dispose();
    assert(!doc.querySelector(".ml-episode-popover"), "关闭看板后残留浮层");
    results.push("切换页面、重新渲染与关闭看板清理浮层");
    const settings = doc.createElement("div"), calls = [];
    const host = { run: async fn => fn(), syncAll: async push => calls.push(push), openGuide: () => calls.push("guide") };
    plugin.renderLibraryActions(settings, host);
    for (const text of ["刷新收藏", "同步本地修改", "打开指南"]) { [...settings.querySelectorAll("button")].find(b => b.textContent === text).click(); await tick(); }
    assert(calls.join() === "false,true,guide", "设置页迁移操作错误或刷新触发回写");
    results.push("插件设置提供只读刷新、主动同步与使用指南");
    return { passed: results.length, results, realNetworkWrites: 0 };
  } finally { panel.dispose(); root.remove(); }
}
