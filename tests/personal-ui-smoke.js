async function runPersonalUiSmoke(plugin, doc) {
  const results = [], root = doc.createElement("div"), assert = (ok, message) => { if (!ok) throw new Error(message); };
  const entries = Array.from({ length: 24 }, (_, i) => ({ fm: {
    bgm_id: i + 1, title: `演示 ${i + 1}`, original_title: `Original ${i + 1}`, subject_type: 2, media_type: "anime", status: "已看",
    score: (i + 1) % 10, collection_updated_at: `2026-01-${String(i + 1).padStart(2, "0")}T12:00:00+08:00`,
    air_date: `2020-01-${String(24 - i).padStart(2, "0")}`, bangumi_tags: i % 2 ? ["剧情向"] : ["纯爱", "2026"],
    bangumi_comment: `第一行 ${i + 1}\n<script>只作为吐槽原文显示</script>`, bangumi_private: i === 0,
    episodes_total: 12, watched_episodes: 12, tags: ["本地标签"], sync_state: "已同步"
  } }));
  entries.push(...[101, 102, 103].map(id => ({ fm: { bgm_id: id, title: `书籍 ${id}`, media_type: "book", subject_type: 1, status: "读过", score: 8,
    bangumi_tags: ["漫画"], bangumi_comment: "书籍吐槽", collection_updated_at: "2026-05-28T12:00:00+08:00", chapters_read: 1, volumes_read: 1 } })));
  entries.push({ fm: { bgm_id: 201, title: "进行中的动画", subject_type: 2, media_type: "anime", status: "在看", bangumi_tags: ["进行中专用"] } });
  let writes = 0, detailCalls = 0;
  const notifications = [];
  const fake = { core: plugin.core, panels: new Set(), busy: false, notes: async () => entries,
    notify: text => notifications.push(text),
    loadSubjectDetail: async id => { detailCalls++; const note = entries.find(e => e.fm.bgm_id === id); return { note,
      snapshot: { subject_type: note.fm.subject_type, status: note.fm.status, score: note.fm.score || 0, chapters_read: 1, volumes_read: 1 },
      collection: { ep_status: 12 }, episodes: [] }; },
    applyBangumiAction: async () => { writes++; }, run: async fn => fn(), manifest: { id: "media-library" }
  };
  root.classList.add("ml-library-view"); root.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:700px"; doc.body.append(root);
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  const change = (selector, value) => { const el = root.querySelector(selector); el.value = value; el.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true })); };
  const tagCount = name => root.querySelector(`.ml-tag-select .ml-drop-option[data-value="${name}"] .ml-drop-num`)?.textContent ?? null;
  const rowIds = () => [...root.querySelectorAll(".ml-subject-row")].map(el => Number(el.dataset.subjectId));
  const completed = type => {
    change(".ml-type-select", String(type));
    root.querySelector('.ml-filter[data-status="2"]').click();
    assert(root.querySelector('.ml-view-tab[aria-pressed="true"]')?.textContent === "收藏", "完成筛选后收藏页未保持选中");
  };
  try {
    await panel.mount();
    assert(panel.viewTabs.textContent === "收藏", "顶部仍有重复的完成分类入口");
    completed(2);
    assert(panel.typeFilter === 2 && panel.filter === 2 && rowIds().length === 24, "收藏库内看过动画筛选错误");
    assert(root.querySelector(".ml-filter.is-active").textContent.startsWith("看过"), "动画完成状态名称错误");
    completed(1);
    assert(rowIds().join() === "101,102,103" && root.querySelector(".ml-filter.is-active").textContent.startsWith("读过"), "读过书籍混入动画或非完成收藏");
    assert(root.querySelectorAll('.ml-view-tab[aria-pressed="true"]').length === 1, "同时选中多个页面入口");
    results.push("收藏库内按类型与完成状态查看，顶部无重复入口");

    assert(tagCount("漫画") === "3" && tagCount("纯爱") === null, "标签计数没有按书籍隔离");
    completed(2);
    assert(tagCount("纯爱") === "12" && tagCount("本地标签") === null, "误用了本地 / 公共标签");
    change(".ml-tag-select", "纯爱");
    assert(panel.tag === "纯爱" && rowIds().length === 12 && rowIds().every(id => id % 2), "个人标签筛选未生效");
    results.push("个人标签计数与筛选按当前媒体 / 状态隔离");

    change(".ml-sort-select", "score");
    let scores = rowIds().map(id => entries.find(e => e.fm.bgm_id === id).fm.score);
    assert(scores.every((score, i) => !i || score <= scores[i - 1]), "评分降序错误");
    root.querySelector(".ml-sort-direction").click();
    scores = rowIds().map(id => entries.find(e => e.fm.bgm_id === id).fm.score);
    assert(scores.every((score, i) => !i || score >= scores[i - 1]), "评分升序错误");
    change(".ml-sort-select", "collected"); assert(rowIds()[0] === 23, "收藏时间没有按最近在前排序");
    change(".ml-sort-select", "released"); assert(rowIds()[0] === 1, "发售日排序错误");
    change(".ml-sort-select", "title"); assert(rowIds().slice(0, 3).join() === "1,3,5", "名称排序未采用自然顺序");
    results.push("评价 / 收藏时间 / 发售日 / 名称排序与升降序");

    root.querySelector(".ml-sort-direction").click();
    const before = rowIds().join();
    const target = root.querySelector('.ml-subject-row[data-subject-id="1"]');
    assert(target, "排序后缺少目标卡片");
    target.click(); await new Promise(resolve => setTimeout(resolve, 0));
    assert(panel.selectedId === 1 && detailCalls === 1, "点击整张卡片未进入详情或重复加载");
    assert(root.querySelector(".ml-detail-comment").textContent === entries[0].fm.bangumi_comment && !root.querySelector("script"), "吐槽被截断或当作 HTML 执行");
    assert(root.querySelector(".ml-detail-tags").textContent.includes("纯爱") && root.querySelector(".ml-private-tag"), "详情标签或可见性缺失");
    panel.showList();
    assert(panel.tag === "纯爱" && panel.sort === "title" && rowIds().join() === before, "详情返回丢失标签或排序");
    results.push("整张卡片进入详情一次，完整吐槽安全显示，返回保留筛选与排序");

    const search = root.querySelector(".ml-search"); search.value = "Original 21"; search.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
    assert(rowIds().join() === "21", "标签与原名搜索没有叠加");
    search.value = "不存在"; search.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
    assert(root.querySelector(".ml-empty") && rowIds().length === 0, "零结果未提示");
    results.push("标签与搜索叠加并处理零结果");

    completed(2); assert(!root.querySelector(".ml-subject-row .ml-personal-tag, .ml-subject-row .ml-row-comment"), "卡片仍堆叠标签或吐槽");
    change(".ml-tag-select", "纯爱");
    assert(panel.tag === "纯爱" && panel.tagSelect.value === "纯爱" && panel.selectedId === null && detailCalls === 1, "标签筛选未生效或误触发详情");
    for (const entry of entries) if (entry.fm.subject_type === 2) entry.fm.bangumi_tags = [];
    await panel.refresh(); await new Promise(resolve => setTimeout(resolve, 150));
    assert(tagCount("纯爱") === "0" && rowIds().length === 0, "远端移除标签后未保留可清除的零结果条件");
    results.push("卡片只保留封面、评分与标题；刷新后标签消失时安全显示零结果");
    fake.loadSubjectDetail = async () => { throw new plugin.core.LibraryError("模拟离线"); };
    await panel.select(101);
    assert(root.querySelector(".ml-detail-comment").textContent === "书籍吐槽" && notifications.at(-1).includes("模拟离线"), "联网失败导致已保存个人资料不可读");
    results.push("离线打开详情仍显示已保存的个人标签与完整吐槽");
    assert(writes === 0, "浏览标签、吐槽或排序触发了远端写入");
    results.push("所有浏览、筛选和排序均不回写 Bangumi");
    return { passed: results.length, results, realNetworkWrites: 0 };
  } finally { panel.dispose(); root.remove(); }
}
