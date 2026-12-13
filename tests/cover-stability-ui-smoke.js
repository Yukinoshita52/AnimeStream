async function runCoverStabilityUiSmoke(plugin, doc) {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms || 0));
  const results = [], C = plugin.core;
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1sAAAAASUVORK5CYII=";
  const coverOf = id => `https://lain.bgm.tv/pic/cover/l/00/00/${id}_x.jpg`;
  const entries = [
    { fm: { bgm_id: 1, title: "在看一", subject_type: 2, status: "在看", episodes_total: 12, watched_episodes: 1, cover: coverOf(1), collection_updated_at: "2026-01-02T00:00:00Z" } },
    { fm: { bgm_id: 2, title: "看过二", subject_type: 2, status: "看过", score: 7, cover: coverOf(2), collection_updated_at: "2026-01-01T00:00:00Z" } },
    { fm: { bgm_id: 3, title: "看过三", subject_type: 2, status: "看过", score: 8, cover: coverOf(3), collection_updated_at: "2025-12-01T00:00:00Z" } }
  ];
  const requested = [], failing = new Set(), broken = new Set();
  const fake = {
    core: C, panels: new Set(), busy: false, manifest: { id: "media-library" }, notes: async () => entries,
    coverModule: plugin.coverModule, notify() {}, refreshBroadcast: async () => {},
    coverSource: async url => {
      requested.push(url);
      if (failing.has(url)) return null;
      return broken.has(url) ? "data:image/png;base64,AAAA" : `${PNG}#${encodeURIComponent(url)}`;
    }
  };
  const root = doc.createElement("div");
  root.classList.add("ml-library-view"); root.style.cssText = "position:fixed;left:-10000px;top:0;width:1100px;height:800px"; doc.body.append(root);
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  const imgs = () => [...root.querySelectorAll(".ml-subject-list img, .ml-watch-strip img")];
  const img = (scope, id) => root.querySelector(`${scope} [data-subject-id="${id}"] img`);
  try {
    await panel.mount(); await tick(80);
    const before = imgs();
    assert(before.length === 4, `封面数量不对：${before.length}`);
    assert(requested.every(url => url.includes("/r/400/pic/cover/l/")), "列表和追番封面应请求 400px 缩略图");
    results.push("列表与追番卡片使用 400px 缩略图");

    let loading = 0;
    const observer = new doc.defaultView.MutationObserver(list => {
      for (const m of list) for (const node of m.addedNodes) if (node.nodeType === 1 && (node.matches(".is-loading") || node.querySelector(".is-loading"))) loading++;
    });
    observer.observe(root, { subtree: true, childList: true });
    for (let i = 0; i < 5; i++) { await panel.refresh(1, { note: entries[0] }); await tick(160); }
    observer.disconnect();
    assert(imgs().every(node => before.includes(node)) && before.every(node => node.isConnected), "数据不变的刷新重建了封面");
    assert(loading === 0, `刷新期间出现 ${loading} 次加载占位`);
    results.push("同步式连续刷新时封面节点保持不变，不回到加载占位");

    const grid2 = img(".ml-subject-list", 2), grid3 = img(".ml-subject-list", 3);
    entries[1] = { fm: { ...entries[1].fm, score: 9 } };
    await panel.refresh(2, { note: entries[1] }); await tick(160);
    assert(img(".ml-subject-list", 2) !== grid2 && img(".ml-subject-list", 3) === grid3, "评分变化时应只重建该卡片");
    assert(root.querySelector('.ml-subject-list [data-subject-id="2"] .ml-card-score').textContent === "★ 9", "评分变化未显示");
    results.push("真实变化只重建对应卡片，其他封面保持");

    const strip1 = img(".ml-watch-strip", 1);
    failing.add("https://lain.bgm.tv/r/400/pic/cover/l/00/00/99_x.jpg");
    entries[0] = { fm: { ...entries[0].fm, cover: coverOf(99) } };
    await panel.refresh(1, { note: entries[0] }); await tick(160);
    const next = img(".ml-watch-strip", 1);
    assert(next && next !== strip1 && next.getAttribute("src").includes(encodeURIComponent(coverOf(99))), "封面地址变化后未更新，或缩略图失败时未回退原图");
    results.push("封面地址变化时更新；缩略图取不到时回退原图");

    requested.length = 0;
    panel.renderRows(); await tick(30);
    assert(requested.length === 0, "已解析的封面再次渲染时不应重新查询");
    results.push("已解析的封面地址在面板内复用，不重复查询缓存");

    const thumb3 = "https://lain.bgm.tv/r/400/pic/cover/l/00/00/3_x.jpg";
    panel.resetCovers(); failing.add(thumb3); failing.add(coverOf(3));
    panel.renderRows(); await tick(80);
    assert(!img(".ml-subject-list", 3) && root.querySelector('.ml-subject-list [data-subject-id="3"] .ml-cover-fallback'), "封面失败时应显示首字占位");
    failing.clear();
    await panel.refresh(2, { note: entries[1] }); await tick(160);
    assert(img(".ml-subject-list", 3), "封面失败后再次刷新没有重试");
    results.push("清空记忆后重新解析；失败的封面在下次刷新时重试");

    panel.resetCovers(); broken.add(thumb3);
    panel.renderRows(); await tick(80);
    // 测试面板在屏幕外，懒加载图片不会真正加载；手动派发加载失败事件。
    img(".ml-subject-list", 3)?.dispatchEvent(new doc.defaultView.Event("error")); await tick(80);
    const recovered = img(".ml-subject-list", 3);
    assert(recovered && recovered.getAttribute("src").includes(encodeURIComponent(coverOf(3))), "缩略图图片加载失败时没有回退原图");
    results.push("缩略图图片加载失败时回退原图（对应关闭封面缓存的直连地址）");
    return { passed: results.length, results };
  } finally { panel.dispose(); root.remove(); }
}
