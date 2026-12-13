async function runCompactDetailUiSmoke(plugin, doc) {
  const results = [], root = doc.createElement("div"), C = plugin.core, writes = [], notices = [];
  const assert = (ok, text) => { if (!ok) throw new Error(text); };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const notes = [
    { fm: { bgm_id: 1, title: "紧凑布局演示", original_title: "A very long original title 氷菓", subject_type: 2, status: "在看", score: 10,
      air_date: "2012-04-22", episodes_total: 22, collection_updated_at: "2026-10-22T09:00:00+08:00", bangumi_tags: ["2012", "校园青春成长", "纯爱"], bangumi_private: true,
      bangumi_comment: "完整原文\n" + "这是一段较长的吐槽，应该可以展开阅读全文。".repeat(12) + "<script>只能显示文本</script>" } },
    { fm: { bgm_id: 2, title: "没有个人资料的动画", subject_type: 2, status: "在看", score: 0, episodes_total: 1 } }
  ];
  const episodes = Array.from({ length: 22 }, (_, i) => ({ type: i < 2 ? 2 : 0, episode: { id: i + 1, sort: i + 1, type: 0, name: `Chapter ${i + 1}` } }));
  episodes.push({ type: 0, episode: { id: 100, sort: 13.5, type: 1 } }, ...[2, 3].flatMap(type => [1, 2].map(sort => ({ type: 0, episode: { id: type * 100 + sort, type, sort } }))));
  let reads = 0;
  const detail = id => { const note = notes.find(n => n.fm.bgm_id === id), rows = id === 1 ? episodes : [{ type: 0, episode: { id: 999, type: 2, sort: 1 } }];
    return { note, episodes: rows, collection: { ep_status: rows.filter(r => r.type === 2).length }, snapshot: C.snapshot({ type: 3, rate: note.fm.score, subject_type: 2 }, rows) }; };
  const fake = { core: C, panels: new Set(), busy: false, notes: async () => notes, notify: text => notices.push(text),
    loadSubjectDetail: async id => { reads++; return detail(id); },
    applyBangumiAction: async (id, action, expected) => {
      writes.push({ id, action, expected }); const plan = C.planImmediateAction(detail(id).snapshot, action, expected, episodes);
      for (const change of plan.episodeChanges) episodes.find(row => row.episode.id === change.id).type = change.type;
      return detail(id);
    }
  };
  root.classList.add("ml-library-view"); root.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:760px"; doc.body.append(root);
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  try {
    await panel.mount(); await panel.select(1);
    const hero = root.querySelector(".ml-detail-overview"), overview = root.querySelector(".ml-overview-info"), main = root.querySelector(".ml-detail-main"), aside = root.querySelector(".ml-detail-aside");
    assert(overview.contains(root.querySelector("h1")) && overview.contains(root.querySelector(".ml-personal")) && aside.contains(root.querySelector(".ml-personal-record")), "概览、个人记录没有放到对应区域");
    assert(root.querySelector(".ml-detail").children.length === 2 && main.getBoundingClientRect().top >= hero.getBoundingClientRect().bottom, "没有采用上下分区");
    assert(!root.querySelector(".ml-my-rating,.ml-stars,.ml-hero-backdrop") && !root.textContent.includes("未评分") && !root.querySelector('[aria-label="评分与批量编辑"]'), "评分或旧批量编辑入口仍在");
    assert(root.querySelector(".ml-private-tag") && root.querySelector(".ml-overview-meta").textContent.includes("2026-10-22"), "收藏时间或隐私标记缺失");
    results.push("紧凑概览只有作品信息与收藏状态，评分与旧编辑入口已删除，标签吐槽在右栏");
    assert(root.querySelectorAll(".ml-episode").length === 22 && root.querySelector('[data-episode-group="0"]').getAttribute("aria-selected") === "true", "没有优先展示本篇");
    assert(root.querySelectorAll(".ml-episode-tab").length === 4, "缺失章节分类");
    const board = root.querySelector(".ml-episode-board"); assert(doc.getElementById(board.getAttribute("aria-labelledby")), "章节面板没有关联标签");
    results.push("本篇默认展示，SP / OP / ED 保留在分组标签中");
    root.querySelector('[data-episode-group="2"]').click();
    assert(root.querySelectorAll(".ml-episode").length === 2 && Math.abs(board.getBoundingClientRect().height - 36) < 1, "少量章节没有按内容收缩");
    assert(reads === 1 && writes.length === 0, "切组触发网络或写入");
    root.querySelector('[data-episode-group="2"]').dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    assert(panel.episodeGroup === 3 && doc.activeElement.dataset.episodeGroup === "3", "方向键没有切组并恢复焦点");
    results.push("切组无网络请求，少量章节收缩，键盘方向键切换");
    assert(aside.querySelector(".ml-infobox") && aside.querySelector(".ml-detail-summary") && aside.textContent.includes("22"), "资料没有直接显示在右栏");
    root.querySelector(".ml-comment-toggle").click();
    assert(root.querySelector(".ml-detail-comment").textContent === notes[0].fm.bangumi_comment && !root.querySelector("script"), "长吐槽截断原文或执行 HTML");
    assert(root.querySelector(".ml-detail-comment").classList.contains("is-expanded"), "长吐槽不能展开");
    results.push("资料直接显示在右栏，长吐槽可展开且完整原文按纯文本显示");
    root.querySelector('[data-episode-group="2"]').click(); root.querySelector('[data-episode-id="201"]').dispatchEvent(new doc.defaultView.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    doc.querySelector('.ml-episode-popover [data-episode-action="2"]').click(); await tick();
    assert(panel.episodeGroup === 2 && root.querySelector('[data-episode-id="201"]').getAttribute("aria-pressed") === "true", "章节操作后丢失分组或状态");
    assert(root.querySelector(".ml-detail-comment").classList.contains("is-expanded"), "操作后丢失展开状态");
    assert(writes.length === 1 && writes[0].action.id === 201, "误改其他章节");
    const fullComment = notes[0].fm.bangumi_comment;
    notes[0].fm.bangumi_comment = "较短的吐槽在窄窗口中也应该完整显示，不应在没有展开按钮时被裁切。";
    panel.renderDetail();
    assert(!root.querySelector(".ml-detail-comment").classList.contains("is-collapsible") && !root.querySelector(".ml-comment-toggle"), "短吐槽被不可展开地截断");
    notes[0].fm.bangumi_comment = fullComment; panel.renderDetail();
    results.push("悬浮菜单照常同步，操作后保留章节分组和资料展开状态");
    for (const width of [360, 640, 1000, 1300]) {
      root.style.width = `${width}px`;
      const entry = root.querySelector(".ml-episode"), rect = entry.getBoundingClientRect();
      assert(Math.abs(rect.width - 36) < 1 && Math.abs(rect.height - 36) < 1, `${width}px 章节按钮被拉伸`);
      assert(panel.content.scrollWidth <= panel.content.clientWidth + 1, `${width}px 详情横向溢出`);
      const h = root.querySelector(".ml-detail-overview").getBoundingClientRect(), m = root.querySelector(".ml-detail-main").getBoundingClientRect();
      assert(m.top >= h.bottom, `${width}px 上下分区重叠`);
      const col = root.querySelector(".ml-detail-column").getBoundingClientRect(), side = root.querySelector(".ml-detail-aside").getBoundingClientRect();
      if (width >= 1300) assert(side.left >= col.right - 1 && side.top < col.bottom, `${width}px 宽窗口没有分成两栏`);
      if (width <= 640) assert(side.top >= col.bottom - 1, `${width}px 窄窗口没有叠成一栏`);
    }
    root.style.width = "1200px";
    results.push("1300px 两栏，640 / 360px 叠成一栏，集数固定 36px 且无横向溢出");
    await panel.select(2);
    assert(!root.querySelector(".ml-personal-record,.ml-detail-comment,.ml-detail-tags") && root.querySelector(".ml-detail-labels").textContent.includes("还没有标签或吐槽"), "没有个人资料时没有完整的空状态");
    assert(panel.episodeGroup === 2 && root.querySelectorAll(".ml-episode").length === 1, "没有本篇时未回退到可用分组");
    await panel.select(1); assert(panel.episodeGroup === 0 && !panel.commentExpanded, "切换条目后没有恢复本篇默认值");
    results.push("空资料不占位，切换条目重置展示状态，无本篇时自动回退");
    fake.loadSubjectDetail = async () => { throw new C.LibraryError("模拟离线"); };
    await panel.select(1);
    assert(root.querySelector(".ml-detail-aside").textContent.includes("完整原文") && notices.at(-1).includes("模拟离线"), "离线时个人资料不可读");
    assert(root.querySelector(".ml-retry-progress") && root.querySelector(".ml-region-error").textContent.includes("模拟离线"), "进度失败没有局部错误与重试");
    results.push("离线仍显示集中存储的个人资料，进度区显示错误与重试");
    return { passed: results.length, results, realNetworkWrites: 0 };
  } finally { panel.dispose(); root.remove(); }
}
