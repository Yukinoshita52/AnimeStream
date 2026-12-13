async function runDetailLoadingUiSmoke(plugin, doc) {
  const results = [], root = doc.createElement("div"), C = plugin.core, notices = [];
  const assert = (ok, text) => { if (!ok) throw new Error(text); };
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms || 0));
  const until = async (test, text) => { for (let i = 0; i < 100; i++) { if (test()) return; await tick(10); } throw new Error(text); };
  const notes = [
    { fm: { bgm_id: 1, title: "青之箱 第二季", subject_type: 2, status: "在看", score: 6, episodes_total: 12, air_date: "2025-10-02" } },
    { fm: { bgm_id: 2, title: "另一部作品", subject_type: 2, status: "在看", score: 0, episodes_total: 2 } }
  ];
  const rows = id => id === 1
    ? Array.from({ length: 12 }, (_, i) => ({ type: i < 3 ? 2 : 0, episode: { id: 100 + i, type: 0, sort: 26 + i, ep: 1 + i, name_cn: `第${26 + i}话标题` } }))
    : [1, 2].map(n => ({ type: 0, episode: { id: 200 + n, type: 0, sort: n, ep: n } }));
  const detail = id => {
    const note = notes.find(n => n.fm.bgm_id === id), episodes = rows(id);
    return { note, episodes, collection: { ep_status: episodes.filter(r => r.type === 2).length, subject: { short_summary: `短简介${id}` } },
      snapshot: C.snapshot({ type: 3, rate: note.fm.score, subject_type: 2 }, episodes), pendingState: "已同步" };
  };
  const progress = [], infos = [];
  const gate = (list, id) => new Promise((resolve, reject) => list.push({ id, resolve, reject }));
  const take = (list, id) => { const index = list.findIndex(item => item.id === id); assert(index >= 0, `没有等待中的请求 ${id}`); return list.splice(index, 1)[0]; };
  const cached = { 1: { at: 0, summary: "缓存里的简介", score: 0, rank: 0, votes: 0, tags: [], infobox: [] } };
  const fake = { core: C, panels: new Set(), busy: false, notes: async () => notes, notify: text => notices.push(text),
    loadSubjectDetail: id => gate(progress, id), subjectInfoCached: async id => cached[id] || null,
    subjectInfo: { fresh: () => false }, loadSubjectInfo: id => gate(infos, id),
    applyBangumiAction: async () => { throw new Error("不应写入"); } };
  root.classList.add("ml-library-view"); root.style.cssText = "position:fixed;left:-10000px;top:0;width:1400px;height:900px"; doc.body.append(root);
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  const text = selector => root.querySelector(selector)?.textContent || "";
  try {
    await panel.mount();
    panel.select(1); await tick(5);
    assert(text("h1") === "青之箱 第二季" && root.querySelector(".ml-loading") && root.querySelector(".ml-episode-skeleton"), "缓存概览或章节占位没有立即显示");
    assert([...root.querySelectorAll(".ml-collection-button")].every(b => b.disabled) && text(".ml-detail-sync").includes("正在更新"), "进度未就绪时收藏按钮可点或没有更新状态");
    await until(() => text(".ml-detail-summary").includes("缓存里的简介") && text(".ml-detail-facts").includes("正在更新资料"), "资料缓存没有先显示");
    assert(progress.length === 1 && infos.length === 1, "进度与资料没有同时请求");
    results.push("打开即显示缓存概览、资料缓存和章节占位，进度与资料同时请求");
    take(infos, 1).reject(new Error("资料超时")); await tick(5);
    assert(root.querySelector(".ml-retry-info") && text(".ml-detail-facts").includes("显示的是缓存") && root.querySelector(".ml-loading"), "资料失败没有局部显示，或影响了进度区");
    assert(!root.querySelector(".ml-breadcrumb button").disabled, "资料失败后返回不可用");
    results.push("资料失败只在资料区显示重试，进度区和返回不受影响");
    take(progress, 1).resolve(detail(1)); await tick(5);
    assert(root.querySelectorAll(".ml-episode").length === 12 && text(".ml-next-title").startsWith("第 29 话"), "章节或下一集没有渲染");
    assert([...root.querySelectorAll(".ml-collection-button")].every(b => !b.disabled) && text(".ml-detail-sync").includes("已更新"), "进度就绪后收藏按钮仍不可用");
    const board = root.querySelector(".ml-episode-board");
    root.querySelector(".ml-retry-info").click(); await tick(5);
    take(infos, 1).resolve({ at: 1, summary: "最新的完整简介", score: 8.1, rank: 120, votes: 3456, tags: ["校园"], infobox: [["动画制作", "某工作室"]] }); await tick(5);
    assert(text(".ml-detail-summary").includes("最新的完整简介") && text(".ml-detail-facts").includes("8.1") && text(".ml-detail-facts").includes("#120") && text(".ml-detail-labels").includes("校园"), "重试后资料没有更新");
    assert(board.isConnected, "资料更新时重画了章节区");
    results.push("进度就绪后启用收藏与下一集；资料重试成功只更新右栏，显示 Bangumi 评分与排名");
    panel.select(1); await tick(5); panel.select(2); await tick(5);
    take(progress, 2).resolve(detail(2)); take(infos, 2).resolve({ at: 1, summary: "B 的简介", score: 0, rank: 0, votes: 0, tags: [], infobox: [] }); await tick(5);
    take(progress, 1).resolve(detail(1)); take(infos, 1).resolve({ at: 1, summary: "A 迟到的简介", score: 0, rank: 0, votes: 0, tags: [], infobox: [] }); await tick(5);
    assert(text("h1") === "另一部作品" && root.querySelectorAll(".ml-episode").length === 2 && text(".ml-detail-summary").includes("B 的简介") && !root.textContent.includes("A 迟到"), "A 的迟到结果覆盖了 B");
    results.push("A→B 快速切换后 A 的迟到进度与资料都被丢弃");
    panel.select(1); await tick(5);
    take(progress, 1).reject(new C.LibraryError("模拟超时")); await tick(5);
    assert(root.querySelector(".ml-retry-progress") && text(".ml-region-error").includes("模拟超时") && !root.querySelector(".ml-next-card"), "进度失败没有局部错误与重试");
    assert(text(".ml-detail-summary").includes("缓存里的简介") || text(".ml-detail-summary").includes("最新的完整简介"), "进度失败影响了资料区");
    root.querySelector(".ml-retry-progress").click(); await tick(5);
    assert(root.querySelector(".ml-loading") && progress.length === 1, "重试没有重新请求进度");
    take(progress, 1).resolve(detail(1)); await tick(5);
    assert(root.querySelectorAll(".ml-episode").length === 12 && !root.querySelector(".ml-region-error"), "重试成功后没有恢复");
    results.push("进度失败显示局部错误，重试只重新请求进度并恢复");
    return { passed: results.length, results, realNetworkWrites: 0 };
  } finally {
    for (const list of [progress, infos]) for (const item of list.splice(0)) item.reject(new Error("测试结束"));
    panel.dispose(); root.remove();
  }
}
