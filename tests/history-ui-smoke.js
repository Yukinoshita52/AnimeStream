async function runHistoryUiSmoke(plugin, doc) {
  const assert = (ok, message) => { if (!ok) throw new Error(message); }, results = [], tick = () => new Promise(r => setTimeout(r, 0));
  const root = doc.createElement("div"), sourceEvents = [], eventErrors = [];
  const onError = event => eventErrors.push(event.error?.message || event.message);
  doc.defaultView.addEventListener("error", onError);
  for (let id = 1; id <= 28; id++) sourceEvents.push({ id, createdAt: 1700000000 + id * 3600, cat: [1, 14, 28].includes(id) ? 3 : 4,
    detail: { version: 1, action: "看过", subjects: [{ id: 42, title: "作品 <img onerror=alert(1)>", type: 2 }], ...([1, 14, 28].includes(id) ? {} : { episode: { id: 100 + id, sort: id, title: "章节原名" } }) } });
  const source = { uid: 7, offset: 8, complete: true, detailsVersion: 1, events: Object.fromEntries(sourceEvents.map(e => [e.id, e])) }, rawBefore = JSON.stringify(source);
  let text = null, readCount = 0, writeCount = 0, receipt, failWrite = false;
  const io = { read: async () => text, write: async (value, expected) => { if (failWrite) throw new plugin.core.LibraryError("模拟磁盘已满"); assert(expected === text, "CAS 失败"); text = value; writeCount++; } };
  const history = new plugin.historyModule.HistoryStore("memory-history", { io }); await history.load();
  const notes = [{ fm: { bgm_id: 42, title: "活动演示", subject_type: 2, status: "在看", score: 8, episodes_total: 24 } }];
  const notices = [];
  const fake = { core: plugin.core, historyUi: plugin.historyUi, history, panels: new Set(), busy: false, historyError: "", notes: async () => notes,
    historyAccount: () => source, notify: text => notices.push(text),
    notifyHistory: () => { for (const p of fake.panels) p.refreshHistoryView(); },
    refreshHistory: async () => { await fake.history.refresh(); fake.notifyHistory(); },
    editHistory: async (row, patch) => { receipt = await fake.history.change(7, row.subjectId, row, patch, row.revision); return receipt; },
    historyNotice: (message, undo) => { notices.push({ message, undo }); },
    loadSubjectDetail: async () => { readCount++; return { note: notes[0], snapshot: { status: "在看", score: 8 }, collection: { ep_status: 0 }, episodes: [] }; }
  };
  const viewTarget = async (id, deleted = false) => plugin.ui.LibraryView.prototype.showHistoryTarget.call({ ready: Promise.resolve(), panel }, 42, id,
    { title: "活动演示", mediaType: 2 }, { deleted });
  root.className = "ml-library-view"; root.style.cssText = "position:fixed;left:-10000px;top:0;width:1000px;height:760px"; doc.body.append(root);
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  const rows = () => plugin.completionHistory.activityRows(source, fake.history.read(), 42);
  const locate = (id, deleted = false) => {
    panel.historyView ||= {}; panel.historyView.deleted = deleted; panel.historyView.editing = null;
    const index = rows().filter(r => r.deleted === deleted).findIndex(r => r.id === id); assert(index >= 0, "未找到目标记录");
    panel.historyView.page = Math.floor(index / 4); panel.renderDetail(); return root.querySelector(`[data-history-event="${id}"]`);
  };
  try {
    await panel.mount(); await panel.select(42);
    root.querySelector('[data-subject-tab="activity"]').click(); await tick();
    assert(root.querySelectorAll(".ml-history-event").length === 4, "没有按四条分页");
    const historyText = root.querySelector(".ml-item-history").textContent;
    assert(!/全部活动|完成记录|有效完成|更正观看日期|Bangumi 原始记录|日期未知|本地删除/.test(historyText), "仍存在已删除的控件或说明");
    assert(root.querySelector(".ml-history-trash").textContent === "已删除 0", "删除入口文案错误");
    assert(root.querySelectorAll(".ml-history-time").length === 4 && readCount === 1, "时间不可点击或浏览触发请求");
    results.push("默认全部活动、四条分页、精简文案，浏览不触发网络");
    await viewTarget(1);
    assert(readCount === 1 && root.querySelector('[data-history-event="1"]'), "核对链接没有定位较早活动，或自动请求了详情");
    assert(doc.activeElement?.dataset.historyTime === "1", "核对链接没有聚焦具体活动时间");
    root.querySelector('[data-subject-tab="progress"]').click(); await tick();
    assert(readCount === 2, "离线定位后主动切到章节没有加载进度");
    await viewTarget(28);
    results.push("清单链接本地定位较早活动并聚焦时间，主动切到章节后才读取最新进度");
    locate(28).querySelector(".ml-history-time").click();
    let input = root.querySelector(".ml-history-editor input"); input.value = "2023-02-29"; input.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
    root.querySelector(".ml-history-save").click(); await tick();
    assert(root.querySelector('[aria-invalid="true"]') && writeCount === 0, "无效日期写入了数据");
    input.value = "2001-06-08 20:30"; input.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
    let evidence = root.querySelector('.ml-history-evidence-input'); evidence.value = "推测：旧备忘录 <img onerror=alert(1)>";
    evidence.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
    panel.renderDetail(); assert(root.querySelector(".ml-history-editor input").value === input.value, "重绘丢失未保存的日期");
    assert(root.querySelector('.ml-history-evidence-input').value === evidence.value, "重绘丢失时间依据草稿");
    root.querySelector(".ml-history-save").click(); await tick();
    assert(rows().find(r => r.id === 28).time.value === "2001-06-08T20:30", "时间修改未持久化");
    assert(rows().find(r => r.id === 28).timeEvidence.includes("旧备忘录"), "时间依据未持久化");
    locate(28);
    assert(root.querySelector(".ml-history-evidence-tag").textContent === "推定" && !root.querySelector('.ml-history-evidence img'), "推定标记或文本安全错误");
    const undoTime = notices.at(-1).undo; await undoTime(); fake.notifyHistory();
    assert(rows().find(r => r.id === 28).timeEvidence === "" && !rows().find(r => r.id === 28).corrected, "撤销时间未同时恢复依据");
    await fake.editHistory(rows().find(r => r.id === 28), { time: plugin.historyTime.parseTime("2001-06-08T20:30"), timeEvidence: "推测：旧备忘录" }); fake.notifyHistory();
    assert(source.events[28].createdAt === sourceEvents[27].createdAt, "改写了原时间");
    results.push("点击时间编辑、闰年校验、日期草稿重绘保留，原始时间不可变");
    locate(28).querySelector(".ml-history-delete").click(); await tick();
    assert(rows().find(r => r.id === 28).deleted && plugin.completionHistory.buildHistory(source, notes, fake.history.read()).records.length === 2, "删除未影响完成计数");
    assert(!root.querySelector('[data-history-event="28"]'), "删除项还在正常列表");
    root.querySelector(".ml-history-trash").click();
    assert(root.querySelector('[data-history-event="28"] .ml-history-delete').textContent === "恢复", "缺少恢复操作");
    root.querySelector('[data-history-event="28"] .ml-history-delete').click(); await tick();
    assert(!rows().find(r => r.id === 28).deleted && rows().find(r => r.id === 28).corrected && rows().find(r => r.id === 28).timeEvidence.includes("旧备忘录"), "恢复丢失日期或时间依据");
    const undo = notices.at(-1).undo; await undo(); fake.notifyHistory();
    assert(rows().find(r => r.id === 28).deleted, "恢复操作不能撤销");
    await viewTarget(28, true);
    assert(panel.historyView.deleted && root.querySelector('[data-history-event="28"]'), "核对链接没有定位已删除记录");
    results.push("逐条删除、完成次数重算、已删除页恢复及撤销，日期保留");
    fake.history = new plugin.historyModule.HistoryStore("memory-history", { io, required: true }); await fake.history.load();
    source.events = JSON.parse(rawBefore).events;
    assert(rows().find(r => r.id === 28).deleted, "重载并同步后记录复活");
    assert(JSON.stringify(source) === rawBefore, "修改了原始热力图来源");
    results.push("跨实例载入并再次同步后删除持续生效，原始活动保持原样");
    const row = rows().find(r => r.id === 27); failWrite = true;
    locate(27).querySelector(".ml-history-delete").click(); await tick(); failWrite = false;
    assert(!rows().find(r => r.id === 27).deleted && notices.at(-1).includes("模拟磁盘已满"), "写盘失败却显示删除成功");
    assert(row.revision === rows().find(r => r.id === 27).revision, "写盘失败推进了版本");
    results.push("写盘失败使用临时通知，列表及修订号保持原状");
    locate(27).querySelector(".ml-history-time").click(); input = root.querySelector(".ml-history-editor input"); input.value = "2019";
    input.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true })); root.querySelector(".ml-history-save").click(); await tick();
    assert(rows().find(r => r.id === 27).time.precision === "year", "年份被补造成日期");
    locate(1).querySelector('.ml-history-time').click(); input = root.querySelector('.ml-history-editor input'); input.value = "";
    evidence = root.querySelector('.ml-history-evidence-input'); evidence.value = "待核对：只记得过去看过";
    input.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); root.querySelector('.ml-history-save').click(); await tick();
    assert(plugin.completionHistory.buildHistory(source, notes, fake.history.read()).records.find(r => r.eventId === 1).watchedTime === null, "日期留空未保留待核对");
    assert(root.querySelector('.ml-history-evidence-tag').textContent === "日期待核对", "待核对日期错误标成推定完成日");
    const pendingUndo = notices.at(-1).undo; await pendingUndo(); fake.notifyHistory();
    assert(!rows().find(r => r.id === 1).timeEvidence, "撤销待核对未恢复明确状态");
    results.push("日期可留空并说明待核对原因，撤销同时恢复时间与依据");
    for (const width of [320, 360, 736, 1200]) {
      root.style.width = width + "px"; locate(27).querySelector(".ml-history-time").click();
      assert(panel.content.scrollWidth <= panel.content.clientWidth + 1, `${width}px 活动或编辑器横向溢出`);
      panel.historyView.editing = null;
    }
    results.push("年精度保留，320 / 360 / 736 / 1200px 活动与编辑器无横向溢出");
    await fake.editHistory(rows().find(r => r.id === 14), { time: plugin.historyTime.parseTime("2022-06"), timeEvidence: "推测：暑假" });
    panel.completionView = { basis: "recorded", media: 1, year: "1999", page: 1000 };
    panel.showTimeline(); await tick();
    assert(root.querySelectorAll(".ml-completion-card").length === 2, "海报时间轴没有按有效整部记录展示");
    assert(!panel.completionEl.querySelector("select, .ml-history-evidence-tag"), "时间轴仍展示筛选器或推定标签");
    assert(panel.completionEl.querySelector('[data-completion-group="2022-06"] .ml-completion-date').textContent === "2022-06", "时间轴没有采用本地修正月份");
    assert([...panel.completionEl.querySelectorAll(".ml-completion-round")].every(el => /^\d+刷$/.test(el.textContent)), "仍使用第N次完成文案");
    for (const width of [320, 360, 736, 1200]) {
      root.style.width = width + "px";
      assert(panel.completionEl.scrollWidth <= panel.completionEl.clientWidth + 1, `${width}px 海报历程横向溢出`);
    }
    root.querySelector('.ml-completion-card').click(); await tick();
    assert(panel.subjectTab === "activity" && root.querySelector(".ml-history-event"), "海报没有定位作品活动");
    assert(!root.querySelector(".ml-item-history img, .ml-item-history script"), "来源文本执行 HTML");
    results.push("时间轴展示有效整部完成，点击海报定位活动，来源内容按纯文本显示");
    root.querySelector('[data-subject-tab="progress"]').click();
    assert(!root.querySelector(".ml-history-events"), "切回章节进度仍残留活动区");
    fake.historyError = "活动修正文件缺失"; root.querySelector('[data-subject-tab="activity"]').click();
    assert(root.querySelector('.ml-item-history [role="alert"]') && !root.querySelector(".ml-history-events"), "修正数据缺失仍悄悄展示被删除记录");
    results.push("章节和活动切换独立，修正文件异常阻止未修正历史误显示");
    fake.historyError = "";
    for (const row of rows().filter(r => r.cat === 3 && !r.deleted)) await fake.editHistory(row, { deleted: true });
    panel.entries = []; panel.showTimeline(); await tick();
    assert(!root.querySelector(".ml-completion-card"), "删除全部完成后仍展示海报");
    root.querySelector(".ml-completion-trash").click();
    assert(root.querySelectorAll(".ml-completion-deleted .ml-history-event").length === 3, "移出收藏的历史作品没有长期恢复入口");
    const readsBefore = readCount;
    root.querySelector(".ml-completion-deleted-title").click(); await tick();
    assert(panel.historyView.deleted && root.querySelector(".ml-item-history .ml-history-delete"), "没有定位已删除作品活动");
    root.querySelector(".ml-item-history .ml-history-delete").click(); await tick();
    assert(rows().filter(r => r.cat === 3 && !r.deleted).length === 1 && readCount === readsBefore, "离线历史作品恢复失败或请求远端");
    results.push("作品已移出收藏且全部完成被删除后，仍可从全局已删除定位并恢复");
    assert(eventErrors.length === 0, `UI 事件发生未捕获异常：${eventErrors.join("; ")}`);
    return { passed: results.length, results, realNetworkWrites: 0, realFileWrites: 0 };
  } finally { panel.dispose(); root.remove(); doc.defaultView.removeEventListener("error", onError); }
}
