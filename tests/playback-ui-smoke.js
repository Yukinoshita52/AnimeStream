async function runPlaybackUiSmoke(plugin, doc) {
  const results = [], writes = [], opened = [], errors = [], root = doc.createElement("div"), C = plugin.core;
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms || 0));
  const until = async (test, message) => { for (let i = 0; i < 100; i++) { if (test()) return; await tick(10); } throw new Error(`${message} ${errors.join("；")}`); };
  const fs = window.require("node:fs/promises"), path = window.require("node:path"), os = window.require("node:os");
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "ml-playback-ui-"));
  const work = path.join(folder, "[ANi] 播放演示");
  await fs.mkdir(work);
  for (const n of [14, 15]) await fs.writeFile(path.join(work, `[ANi] 播放演示 - ${n} [1080P].mp4`), "video");
  await fs.writeFile(path.join(work, "说明 未识别.mp4"), "video");
  const fm = { bgm_id: 42, title: "播放演示", subject_type: 2, status: "在看", score: 7, episodes_total: 3, watched_episodes: 1, collection_updated_at: "a" };
  const note = { fm }, none = { fm: { ...fm, bgm_id: 43, title: "未绑定" } };
  const episodes = [
    { type: 2, episode: { id: 11, sort: 13, type: 0, name: "A" } },
    { type: 0, episode: { id: 12, sort: 14, type: 0, name: "B" } },
    { type: 0, episode: { id: 13, sort: 15, type: 0, name: "C" } }
  ];
  const detail = () => ({ note, episodes, collection: { ep_status: episodes.filter(r => r.type === 2).length }, snapshot: C.snapshot({ type: 3, rate: 7, subject_type: 2 }, episodes) });
  let raw = null, fake;
  const io = { read: async () => raw, write: async text => { raw = text; } };
  fake = { core: C, app: plugin.app, panels: new Set(), busy: false, settings: { downloadRoot: folder, resourceFolder: folder }, notes: async () => [note, none],
    notify: (text, error) => { if (error) errors.push(text); }, clientForWrite: async () => ({ episodes: async () => episodes }), loadSubjectDetail: async () => detail(),
    applyBangumiAction: async (id, action, expected) => { writes.push({ id, action, expected }); episodes.find(r => r.episode.id === action.id).type = action.value; fm.collection_updated_at += "b"; fake.playback.invalidate(id); return detail(); }
  };
  fake.playback = new plugin.playbackModule.Playback(fake, "unused", { io, Modal: plugin.playback?.Modal || window.require("obsidian").Modal, openPath: async target => { opened.push(target); return ""; } });
  root.classList.add("ml-library-view"); root.style.cssText = "position:fixed;left:10px;top:10px;width:1000px;height:700px;z-index:9000"; doc.body.append(root);
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  const card = id => root.querySelector(`.ml-watch-card[data-subject-id="${id}"]`);
  const visible = el => !!el && el.getBoundingClientRect().width > 0;
  try {
    await panel.mount(); await panel.select(42); await tick();
    assert(root.querySelector(".ml-local-row").textContent.includes("未绑定"), "未绑定时没有显示绑定入口");
    root.querySelector(".ml-local-bind").click();
    await until(() => doc.querySelector(".ml-bind-item"), "绑定弹窗没有列出目录");
    const item = doc.querySelector(".ml-bind-item");
    assert(item.classList.contains("is-suggested") && item.textContent.includes("★") && item.textContent.includes("3 个视频"), "同名目录没有排前或计数错误");
    item.click();
    await until(() => root.querySelector(".ml-episode.has-file"), "绑定后章节格没有文件标记");
    assert(!doc.querySelector(".ml-bind-item"), "绑定后弹窗没有关闭");
    assert(root.querySelector(".ml-local-row").textContent.includes("1 个文件未识别"), "没有显示未识别文件");
    assert(root.querySelector('[data-episode-id="12"]').classList.contains("has-file") && !root.querySelector('[data-episode-id="11"]').classList.contains("has-file"), "文件标记错误");
    results.push("详情页绑定一次，同名目录排前，章节格标出有文件的集，未识别文件有提示");
    root.querySelector('[data-episode-id="13"]').dispatchEvent(new doc.defaultView.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const pop = doc.querySelector(".ml-episode-popover");
    assert([...pop.querySelectorAll(".ml-episode-menu-action")].map(b => b.textContent).join() === "▶ 播放,看过,看到,想看,抛弃", "章节菜单缺少播放");
    pop.querySelector('[data-episode-action="play"]').click();
    await until(() => opened.length === 1, "章节菜单没有打开文件");
    assert(opened[0].endsWith("- 15 [1080P].mp4") && !writes.length && !raw.includes('"42": 13'), "章节菜单播放了错误文件、写入了 Bangumi 或改变了下一集");
    results.push("章节菜单可播放任意有文件的集，单击格子仍是标记");
    panel.back?.(); panel.selectedId = null; panel.screen = "library"; await panel.showList?.();
    panel.renderWatching();
    await until(() => visible(card(42)?.querySelector(".ml-watch-play")), "追番卡片没有显示播放");
    assert(card(42).querySelector(".ml-watch-play").textContent === "▶ 第 14 集" && !visible(card(42).querySelector(".ml-watch-next")), "下一集播放按钮错误或 +1 未隐藏");
    assert(visible(card(43).querySelector(".ml-watch-next")), "未绑定条目应保留 +1");
    const rect = card(42).querySelector(".ml-watch-actions").getBoundingClientRect(), box = card(42).getBoundingClientRect();
    assert(rect.right <= box.right && card(42).querySelector(".ml-watch-title").getBoundingClientRect().width > 40, "卡片按钮挤压或溢出");
    results.push("有文件显示 ▶ 第 N 集，未绑定保留 +1，布局不溢出");
    card(42).querySelector(".ml-watch-play").click();
    await until(() => card(42)?.querySelector(".ml-watch-done"), "播放后没有出现看过");
    assert(opened.at(-1).endsWith("- 14 [1080P].mp4") && !writes.length, "播放不能自动标记看过");
    results.push("播放只打开文件，不写 Bangumi");
    card(42).querySelector(".ml-watch-done").dispatchEvent(new doc.defaultView.MouseEvent("click", { bubbles: true, detail: 2 }));
    await tick(10);
    assert(!writes.length, "双击播放按钮的第二击写入了看过");
    results.push("双击播放不会连带标记看过");
    card(42).querySelector(".ml-watch-done").click();
    await until(() => writes.length === 1, "看过没有写入");
    assert(writes[0].action.id === 12 && writes[0].action.value === 2 && writes[0].expected === 0, "看过标错章节");
    await tick(20); panel.renderWatching();
    await until(() => card(42)?.querySelector(".ml-watch-play")?.textContent === "▶ 第 15 集", "看过后没有前进到下一集");
    assert(JSON.parse(raw).played[42] === undefined, "看过后没有清除播放记录");
    results.push("看过标记实际播放的那一集，然后前进到下一集");
    episodes.forEach((row, i) => { row.episode.ep = 12 + i; });
    const mixed = path.join(folder, "[Sub] 编号演示");
    await fs.mkdir(mixed);
    for (const n of [13, 14]) await fs.writeFile(path.join(mixed, `[Sub] 编号演示 - ${n} [1080P].mp4`), "video");
    await fake.playback.bind(42, { folder: "[Sub] 编号演示", series: "" });
    await panel.select(42); await tick();
    await until(() => root.querySelector(".ml-local-row")?.textContent.includes("2 个文件编号待确认"), "编号有歧义时没有提示待确认");
    assert(!root.querySelector(".ml-episode.has-file"), "编号有歧义时不应标记任何章节有文件");
    root.querySelector(".ml-local-numbering").click();
    await until(() => doc.querySelector('.ml-numbering-item[data-numbering="sort"]'), "编号方式弹窗没有打开");
    assert(doc.querySelector('.ml-numbering-item[data-numbering="auto"]').getAttribute("aria-pressed") === "true", "当前编号方式没有标出");
    assert(doc.querySelector('.ml-numbering-item[data-numbering="sort"]').textContent.includes("13、14、15"), "连续编号没有给出页面编号示例");
    doc.querySelector('.ml-numbering-item[data-numbering="sort"]').click();
    await until(() => root.querySelector('[data-episode-id="11"]')?.classList.contains("has-file"), "确认连续编号后没有关联章节");
    assert(root.querySelector('[data-episode-id="12"]').classList.contains("has-file") && !root.querySelector('[data-episode-id="13"]').classList.contains("has-file"), "连续编号关联错位");
    assert(JSON.parse(raw).bindings[42].numbering === "sort", `编号方式没有保存：${raw}`);
    assert(!root.querySelector(".ml-local-row").textContent.includes("待确认"), `提示未消失：${root.querySelector(".ml-local-row").textContent}`);
    assert(root.querySelector(".ml-local-numbering"), "手动指定后应保留编号方式入口");
    results.push("编号有歧义时不猜测，提示待确认；指定连续编号后保存并按页面编号关联");
    return { passed: results.length, results, realNetworkWrites: 0 };
  } finally {
    panel.dispose(); root.remove();
    for (const el of doc.querySelectorAll(".modal-container")) if (el.querySelector(".ml-bind-list")) el.remove();
    await fs.rm(folder, { recursive: true, force: true });
  }
}
