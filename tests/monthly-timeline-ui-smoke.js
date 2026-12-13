async function runMonthlyTimelineUiSmoke(plugin, doc) {
  const assert = (ok, message) => { if (!ok) throw new Error(message); }, tick = () => new Promise(resolve => setTimeout(resolve, 0)), results = [];
  const root = doc.createElement("div"), errors = [], onError = event => errors.push(event.error?.message || event.message);
  root.className = "ml-library-view"; root.style.cssText = "position:fixed;left:-10000px;top:0;width:1000px;height:760px"; doc.body.append(root);
  doc.defaultView.addEventListener("error", onError);
  const event = (id, subjectId, date, type = 2, rating = 8) => ({ id, createdAt: Date.parse(date + "T12:00:00Z") / 1000, cat: 3,
    detail: { version: 1, action: type === 1 ? "读过" : "看过", subjects: [{ id: subjectId, title: `作品 ${subjectId}`, type }], ...(rating ? { rating } : {}) } });
  const events = Array.from({ length: 15 }, (_, i) => event(i + 1, 42, `2026-05-${String(i + 1).padStart(2, "0")}`, 2, i === 1 ? 0 : 8));
  events.push(event(31, 43, "2026-06-01", 1), event(32, 44, "2026-06-02"), event(41, 45, "2026-04-01"),
    event(51, 46, "2026-06-03"), event(52, 47, "2026-06-04"), event(53, 48, "2026-04-02"));
  const source = { uid: 7, offset: 8, complete: true, detailsVersion: 1, events: Object.fromEntries(events.map(e => [e.id, e])) }, rawBefore = JSON.stringify(source);
  let raw = null, reads = 0;
  const io = { read: async () => raw, write: async (value, expected) => { assert(expected === raw, "CAS冲突"); raw = value; } };
  const history = new plugin.historyModule.HistoryStore("memory-monthly-timeline", { io }); await history.load();
  for (const [id, subjectId, value] of [[51, 46, "2024"], [52, 47, null], [53, 48, "2018-06"]])
    await history.change(7, subjectId, source.events[id], { time: value ? plugin.historyTime.parseTime(value) : null, timeEvidence: value ? "推测：旧笔记" : "待核对：日期未知" });
  const savedBefore = raw, entries = [...new Map(events.map(e => [e.detail.subjects[0].id, { fm: { bgm_id: e.detail.subjects[0].id, title: e.detail.subjects[0].title, subject_type: e.detail.subjects[0].type, status: "看过", score: 10 } }])).values()];
  const fake = { core: plugin.core, historyUi: plugin.historyUi, history, panels: new Set(), busy: false, historyError: "", notes: async () => entries,
    historyAccount: () => source, notify: message => { throw new Error(message); }, refreshHistory: async () => {},
    loadSubjectDetail: async id => { reads++; const note = entries.find(n => n.fm.bgm_id === id); return { note, snapshot: { status: note.fm.status, score: note.fm.score }, episodes: [] }; } };
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  const groups = () => [...root.querySelectorAll(".ml-completion-group")], rows = () => [...root.querySelectorAll(".ml-completion-card")];
  try {
    await panel.mount();
    panel.completionView = { basis: "recorded", media: 1, year: "1999", page: 0 }; panel.showTimeline(); await tick();
    assert(!panel.completionEl.querySelector("select"), "仍存在三个筛选器");
    assert(groups().map(g => g.dataset.completionGroup).join(",") === "2026-06,2026-05", "旧筛选条件影响了统一时间轴");
    assert(rows().length === 17 && groups()[1].querySelectorAll(".ml-completion-card").length === 15, "同月超过12条仍被截断");
    results.push("移除三个筛选器并忽略旧筛选状态；同月15条完整展示，动画与书籍共用时间轴");
    const badges = [...root.querySelectorAll(".ml-completion-round")];
    assert(badges.some(b => b.textContent === "15刷" && b.dataset.roundLevel === "5"), "高轮次被截成5刷");
    assert(!/第\s*\d+\s*次完成|推定|记录时间|观看日期/.test(panel.completionEl.textContent), "卡片还保留旧文案");
    const colors = [1,2,3,4,5].map(n => doc.defaultView.getComputedStyle(root.querySelector(`.ml-completion-round[data-round-level="${n}"]`)).backgroundColor);
    assert(new Set(colors).size === 5 && !colors.includes("rgba(0, 0, 0, 0)"), "刷数颜色没有分档");
    for (const meta of root.querySelectorAll(".ml-completion-meta")) {
      const badge = meta.querySelector(".ml-completion-round"), rating = meta.querySelector(".ml-completion-rating");
      if (rating) { const b = badge.getBoundingClientRect(), r = rating.getBoundingClientRect(); assert(Math.abs((b.top+b.bottom-r.top-r.bottom)/2) <= 1, "刷数与评分没有同一行居中"); }
    }
    assert(rows().find(c => c.dataset.completionKey === "7:42:2").querySelectorAll(".ml-completion-meta > *").length === 1, "未评分仍有占位");
    results.push("N刷与评分同行、五档配色、15刷保留真实数字，未评分无占位");
    const firstKeys = rows().map(c => c.dataset.completionKey);
    root.querySelector('[data-completion-page="next"]').click();
    assert(groups().map(g => g.dataset.completionGroup).join(",") === "2026-04,2024", "翻页没有以整月分组为单位");
    assert(groups()[1].querySelector("h3").textContent === "2024 年 · 月份未记", "年精度被编造出月份");
    assert(groups()[1].querySelector(".ml-completion-date").textContent === "2024", "年精度卡片时间错误");
    root.querySelector('[data-completion-page="next"]').click();
    assert(groups().map(g => g.dataset.completionGroup).join(",") === "2018-06,unknown", "本地修正或未知时间错误归组");
    assert(groups()[0].querySelector(".ml-completion-date").textContent === "2018-06" && !groups()[0].querySelector(".ml-history-evidence-tag"), "修正月份未采用或展示了推定标记");
    assert(!groups()[1].querySelector(".ml-completion-date"), "未知时间回退成了批量入库日");
    assert(root.querySelector('[data-completion-page="next"]').disabled, "末页仍可继续翻页");
    root.querySelector('[data-completion-page="prev"]').click(); root.querySelector('[data-completion-page="prev"]').click();
    assert(rows().map(c => c.dataset.completionKey).join() === firstKeys.join(), "返回后记录丢失或重新编号");
    results.push("每页两组完整翻页；本地月份、仅年份和未知时间分别归组，不改变刷数");
    for (const width of [320,360,736,1200]) {
      root.style.width = width + "px";
      assert(panel.completionEl.scrollWidth <= panel.completionEl.clientWidth + 1, `${width}px横向溢出`);
      for (const meta of root.querySelectorAll(".ml-completion-meta")) assert(meta.scrollWidth <= meta.parentElement.clientWidth + 1, `${width}px刷数评分溢出`);
    }
    results.push("320 / 360 / 736 / 1200px 月份海报、分页和刷数评分无横向溢出");
    assert(reads === 0, "时间轴翻页或浏览触发了条目请求");
    rows().find(c => c.dataset.completionKey === "7:42:15").click(); await tick();
    assert(panel.selectedId === 42 && panel.subjectTab === "activity" && root.querySelector('[data-history-event="15"]'), "卡片未定位具体活动");
    assert(JSON.stringify(source) === rawBefore && raw === savedBefore, "展示修改了源数据或修正数据");
    assert(errors.length === 0, errors.join("; "));
    results.push("时间轴浏览和翻页不读取条目；主动点击定位该次活动，原始数据和修正文件不变");
    return { passed: results.length, results, realNetworkWrites: 0, realFileWrites: 0 };
  } finally { panel.dispose(); root.remove(); doc.defaultView.removeEventListener("error", onError); }
}
