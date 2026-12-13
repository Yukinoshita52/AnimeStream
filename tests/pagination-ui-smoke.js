async function runPaginationUiSmoke(plugin, doc) {
  const results = [], root = doc.createElement("div"), cleanup = [];
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const entries = Array.from({ length: 65 }, (_, i) => ({ notePath: null, fm: {
    bgm_id: i + 1, title: `测试作品 ${String(i + 1).padStart(2, "0")}`, original_title: `Original ${i + 1}`,
    media_type: i < 33 ? "anime" : "book", subject_type: i < 33 ? 2 : 1,
    status: i < 33 ? "在看" : "在读", watched_episode_ids: [1], chapters_read: 1, episodes_total: 12,
    air_date: "2026-10-01", sync_state: "已同步", cover: `https://example.invalid/${i + 1}.jpg`
  } }));
  let current = entries, detailCalls = 0, writes = 0, detailGate;
  const fake = {
    core: plugin.core, panels: new Set(), busy: false, manifest: { id: "media-library" },
    notes: async () => current,
    coverSource: async () => null,
    loadSubjectDetail: async id => { detailCalls++; if (detailGate) await detailGate; return { note: entries.find(n => n.fm.bgm_id === id) }; },
    applyBangumiAction: async () => { writes++; },
    heatmapUi: { Heatmap: class {
      constructor(p, el) { this.el = el; }
      render() { this.el.textContent = "模拟活动"; }
    } }
  };
  const panel = new plugin.ui.LibraryPanel(fake, root, { register: fn => cleanup.push(fn) });
  const rows = () => [...root.querySelectorAll(".ml-subject-row")].map(el => Number(el.dataset.subjectId));
  const click = selector => { const el = root.querySelector(selector); assert(el, `缺少 ${selector}`); el.click(); };
  const change = (selector, value) => { const el = root.querySelector(selector); el.value = value; el.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true })); };
  const search = value => { const el = root.querySelector(".ml-search"); el.value = value; el.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true })); };
  try {
    await panel.mount(); await tick();
    assert(rows().length === 24 && new Set(rows()).size === 24, "首屏不是 24 项");
    assert(!root.querySelector(".ml-list-end").hidden && root.querySelector(".ml-results-count").textContent === "65 部", "还有更多时未提供加载入口或总数错误");
    assert(!root.querySelector(".ml-pagination, .ml-page-size"), "仍保留分页栏或每页条数");
    results.push("首屏 24 项，提供加载更多，无分页栏");

    const first = rows(); click(".ml-load-more");
    assert(rows().length === 48 && rows().slice(0, 24).join() === first.join(), "加载更多重复或打乱顺序");
    click(".ml-load-more");
    assert(rows().length === 65 && new Set(rows()).size === 65 && root.querySelector(".ml-list-end").hidden, "到底后未隐藏加载入口");
    assert(detailCalls === 0 && writes === 0, "加载更多调用了条目或写入接口");
    results.push("追加加载不重复，到底隐藏入口，不读取远端或写入");

    search("测试作品 0");
    assert(rows().length === 9 && root.querySelector(".ml-list-end").hidden, "搜索没有重置列表");
    search("无此收藏");
    assert(rows().length === 0 && root.querySelector(".ml-empty") && root.querySelector(".ml-list-end").hidden, "零结果没有归位");
    search("ORIGINAL 65"); assert(rows().join() === "65", "原名搜索失效");
    search(""); assert(rows().length === 24, "清空搜索未回到首屏数量");
    results.push("搜索重置列表、零结果与原名搜索");

    click(".ml-load-more"); const loaded = rows().join();
    await panel.select(rows()[30]); panel.showList();
    assert(rows().join() === loaded, "详情返回丢失已加载的条目");
    results.push("详情返回保留已加载数量");

    change(".ml-type-select", "1");
    assert(panel.typeFilter === 1 && rows().length === 24 && rows().every(id => id > 33), "类型筛选未重置列表");
    click('.ml-filter[data-status="3"]');
    assert(panel.filter === 3 && rows().length === 24 && rows().every(id => id > 33), "状态筛选错误");
    panel.showActivity();
    assert(panel.screen === "timeline" && panel.layout.hidden && !panel.reviewEl.hidden && panel.reviewEl.contains(panel.heatmap.el), "回顾页未合并热力图");
    panel.showList();
    assert(panel.typeFilter === 1 && panel.filter === 3 && panel.reviewEl.hidden && !panel.layout.hidden, "回顾返回丢失收藏条件");
    results.push("类型 / 状态筛选重置列表，回顾页合并热力图且返回保留条件");

    current = entries.filter(n => n.fm.bgm_id > 33).slice(0, 5);
    await panel.refresh(); await new Promise(resolve => setTimeout(resolve, 150));
    assert(rows().length === 5 && root.querySelector(".ml-list-end").hidden, "刷新后结果减少未更新");
    results.push("刷新导致结果减少时同步收缩");

    let release; detailGate = new Promise(resolve => { release = resolve; });
    const loading = panel.select(rows()[0]); panel.showActivity(); release(); await loading;
    assert(panel.screen === "timeline" && panel.layout.hidden && panel.detail === null, "迟到详情覆盖回顾页");
    assert(writes === 0, "浏览操作触发了写入");
    results.push("迟到详情不覆盖回顾页，无远端写入");

    root.classList.add("ml-library-view");
    root.style.cssText = "position:fixed;left:-10000px;top:0;height:640px";
    doc.body.append(root);
    current = entries; panel.entries = entries; panel.typeFilter = 0; panel.filter = "全部"; panel.showList();
    for (const width of [360, 640, 1000, 1300]) {
      root.style.width = `${width}px`;
      await new Promise(resolve => doc.defaultView.requestAnimationFrame(resolve));
      assert(root.scrollWidth <= root.clientWidth + 1, `${width}px 看板横向溢出`);
      const card = root.querySelector(".ml-subject-row").getBoundingClientRect();
      assert(card.width >= 100 && card.width <= 240, `${width}px 卡片宽度 ${card.width} 不合理`);
      panel.content.scrollTop = 600; await tick();
      const controls = root.querySelector(".ml-collection-controls").getBoundingClientRect(), content = panel.content.getBoundingClientRect();
      assert(Math.abs(controls.top - content.top) < 2, `${width}px 筛选栏未吸顶`);
      panel.content.scrollTop = 0;
    }
    results.push("360 / 640 / 1000 / 1300px 网格不溢出且筛选栏吸顶");
    panel.content.scrollTop = 600; await tick(); const listScroll = panel.content.scrollTop;
    await panel.select(rows()[0]);
    assert(panel.content.scrollTop === 0, "进入详情未回到顶部");
    panel.showList(); await tick();
    assert(Math.abs(panel.content.scrollTop - listScroll) < 2, "返回列表未恢复滚动位置");
    results.push("进入详情回到顶部，返回列表恢复原位置");
    return { passed: results.length, results };
  } finally { panel.dispose(); root.remove(); }
}
