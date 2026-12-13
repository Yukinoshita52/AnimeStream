"use strict";

const H = require("./completion-history");
const Time = require("./history-time");
const scrollToTop = root => {
  const scroller = root.closest(".ml-review-region") || root;
  const offset = root.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  if (offset < 0) scroller.scrollTop = Math.max(0, scroller.scrollTop + offset);
};

function state(panel) {
  return panel.historyView ||= { page: 0, deleted: false, editing: null };
}
function summary(row, mediaType) {
  const d = row.detail;
  if (row.cat === 3) return `${d.action} · 整部`;
  if (d.episode) {
    const e = d.episode, kind = { 1: "特别篇", 2: "片头曲", 3: "片尾曲", 4: "预告", 5: "其他章节", 6: "其他章节" }[e.type];
    return `${d.action}${kind ? `${kind} ${e.sort ?? ""}` : `第 ${e.sort ?? "?"} ${mediaType === 3 ? "曲" : mediaType === 1 ? "话" : "集"}`}`;
  }
  const parts = [];
  if (d.progress?.episodes != null) parts.push(`${d.progress.episodes} ${mediaType === 3 ? "曲" : "话"}`);
  if (d.progress?.volumes != null) parts.push(`${d.progress.volumes} 卷`);
  return `${d.action}${parts.length ? ` · ${parts.join(" / ")}` : ""}`;
}
function errorView(panel, root) {
  if (!panel.plugin.historyError) return false;
  root.createEl("p", { text: panel.plugin.historyError, cls: "ml-history-error", attr: { role: "alert" } });
  return true;
}
async function change(panel, row, patch, message) {
  if (panel.historyPending) return;
  panel.historyPending = true; panel.episodeMenu?.close();
  for (const control of panel.el.querySelectorAll("[data-history-write]")) control.disabled = true;
  try {
    const receipt = await panel.plugin.editHistory(row, patch);
    state(panel).editing = null; delete state(panel).draft;
    panel.plugin.historyNotice(message, async () => {
      const undo = Object.hasOwn(patch, "deleted") ? { deleted: !!receipt.before?.deletedAt } : { time: receipt.before?.time || null, timeEvidence: receipt.before?.timeEvidence || "" };
      await panel.plugin.editHistory({ ...row, revision: receipt.after.revision }, undo);
    });
  } catch (e) { panel.showError(e); }
  finally { panel.historyPending = false; panel.plugin.notifyHistory(); }
}
function editor(panel, parent, row, helpers) {
  const { button } = helpers, form = parent.createEl("form", { cls: "ml-history-editor", attr: { "aria-label": "修改活动时间" } });
  const input = form.createEl("input", { type: "text", attr: { "aria-label": "本地活动时间", placeholder: "YYYY-MM-DD HH:mm", autocomplete: "off" } });
  const view = state(panel);
  input.value = view.draft?.key === row.key ? view.draft.value : !row.corrected && row.timeEvidence ? "" : row.time.value.replace("T", " ");
  const evidence = form.createEl("textarea", { cls: "ml-history-evidence-input", attr: { "aria-label": "本地时间依据", placeholder: "时间依据（留空表示明确；推定时填写依据或范围）", rows: "2", maxlength: "2000" } });
  evidence.value = view.draft?.key === row.key ? view.draft.evidence ?? row.timeEvidence : row.timeEvidence;
  const draft = () => { view.draft = { key: row.key, value: input.value, evidence: evidence.value }; };
  input.addEventListener("input", draft); evidence.addEventListener("input", draft);
  const controls = form.createDiv({ cls: "ml-history-editor-actions" });
  const save = button(controls, "保存", () => {}, "ml-history-save"); save.type = "submit";
  button(controls, "使用原时间", () => change(panel, row, { time: null, timeEvidence: "" }, "已恢复原活动时间并清空时间依据"), "ml-text-button");
  const cancel = () => { view.editing = null; delete view.draft; panel.renderDetail(); panel.content.querySelector(`[data-history-time="${row.id}"]`)?.focus(); };
  button(controls, "取消", cancel, "ml-text-button");
  const offset = row.time.offset;
  form.createDiv({ text: `UTC${offset >= 0 ? "+" : ""}${offset} · 可填写年、年月、日期或日期时间`, cls: "ml-muted ml-history-date-hint" });
  const error = form.createDiv({ cls: "ml-history-error", attr: { role: "alert" } });
  for (const control of form.querySelectorAll("button,input,textarea")) control.dataset.historyWrite = "true";
  form.addEventListener("submit", event => {
    event.preventDefault();
    const value = input.value.trim(), time = value ? Time.parseTime(value.replace(" ", "T"), offset) : null;
    if (value && !time || !value && !evidence.value.trim()) {
      error.textContent = value ? "时间无效，请使用 YYYY、YYYY-MM、YYYY-MM-DD 或 YYYY-MM-DD HH:mm" : "日期留空时请填写待核对原因；采用原活动时间可点击“使用原时间”";
      input.setAttribute("aria-invalid", "true"); input.focus(); return;
    }
    change(panel, row, { time, timeEvidence: evidence.value }, "已保存本地活动时间与依据");
  });
  form.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); cancel(); } });
  queueMicrotask(() => { if (form.isConnected && !panel.disposed) { input.focus(); input.select(); } });
}
function pager(root, total, page, size, update, button) {
  const pages = Math.max(1, Math.ceil(total / size)), el = root.createDiv({ cls: "ml-history-pagination" });
  el.createSpan({ text: total ? `${page * size + 1}–${Math.min(total, (page + 1) * size)} / ${total}` : "0 条" });
  const controls = el.createDiv();
  const prev = button(controls, "上一页", () => update(page - 1)); prev.disabled = page <= 0;
  const next = button(controls, "下一页", () => update(page + 1)); next.disabled = page >= pages - 1;
}
function renderActivity(panel, root, meta, helpers) {
  const { button } = helpers, view = state(panel);
  root.classList.add("ml-item-history");
  if (errorView(panel, root)) return;
  const account = panel.plugin.historyAccount(), all = H.activityRows(account, panel.plugin.history.read(), panel.selectedId);
  const deleted = all.filter(r => r.deleted), visible = all.filter(r => r.deleted === view.deleted);
  if (panel.historyTarget) {
    const index = visible.findIndex(r => r.id === panel.historyTarget);
    if (index >= 0) view.page = Math.floor(index / 4);
    panel.historyTarget = null;
  }
  view.page = Math.max(0, Math.min(view.page, Math.ceil(visible.length / 4) - 1));
  const toolbar = root.createDiv({ cls: "ml-history-toolbar" });
  const trash = button(toolbar, view.deleted ? "‹ 返回活动" : `已删除 ${deleted.length}`, () => {
    view.deleted = !view.deleted; view.page = 0; view.editing = null; panel.renderDetail();
    panel.content.querySelector(".ml-history-trash")?.focus();
  }, "ml-text-button ml-history-trash");
  trash.setAttribute("aria-pressed", String(view.deleted));
  if (view.deleted) toolbar.createSpan({ text: `已删除 ${deleted.length}`, cls: "ml-muted" });
  const list = root.createEl("ol", { cls: "ml-history-events", attr: { "aria-label": view.deleted ? "已删除的活动" : "作品活动" } });
  for (const row of visible.slice(view.page * 4, (view.page + 1) * 4)) {
    const li = list.createEl("li", { cls: `ml-history-event${row.deleted ? " is-deleted" : ""}` });
    li.dataset.historyEvent = String(row.id);
    const body = li.createDiv({ cls: "ml-history-event-body" }), heading = body.createDiv({ cls: "ml-history-event-heading" });
    heading.createEl("strong", { text: summary(row, meta.id) });
    const time = button(heading, "", () => { view.editing = row.key; panel.renderDetail(); }, "ml-history-time");
    time.dataset.historyTime = String(row.id); time.dataset.historyWrite = "true";
    time.createEl("time", { text: Time.label(row.time), attr: { datetime: row.time.value } });
    time.setAttribute("aria-label", `${Time.label(row.time)}，修改本地活动时间`);
    time.title = `${row.corrected ? "本地已修改 · " : ""}点击修改时间；Bangumi 原始时间 ${Time.recordedTime(row.recordedAt, account.offset).replace("T", " ")}`;
    if (row.timeEvidence) {
      heading.createSpan({ text: row.corrected ? "推定" : "日期待核对", cls: "ml-history-evidence-tag" });
      body.createDiv({ text: row.timeEvidence, cls: "ml-history-secondary ml-history-evidence" });
    }
    const secondary = [row.detail.episode?.title, row.detail.rating ? `评分 ${row.detail.rating}` : "", row.detail.note].filter(Boolean).join(" · ");
    if (secondary) body.createDiv({ text: secondary, cls: "ml-history-secondary" });
    if (row.sourceMissing) body.createSpan({ text: "本地保留", cls: "ml-muted ml-history-local" });
    const action = button(li, row.deleted ? "恢复" : "删除", () => change(panel, row, { deleted: !row.deleted }, row.deleted ? "已恢复活动" : "已删除活动，可在“已删除”中恢复"), "ml-text-button ml-history-delete");
    action.dataset.historyWrite = "true";
    if (view.editing === row.key) editor(panel, body, row, helpers);
  }
  if (!visible.length) root.createEl("p", { text: view.deleted ? "没有已删除活动" : "暂无活动记录", cls: "ml-muted" });
  pager(root, visible.length, view.page, 4, page => { view.page = page; view.editing = null; panel.renderDetail(); panel.content.querySelector(".ml-history-events")?.scrollIntoView({ block: "nearest" }); }, button);
  for (const control of root.querySelectorAll("[data-history-write]")) control.disabled = !!panel.historyPending;
}

function renderTimeline(panel, helpers) {
  const { button, cover } = helpers, root = panel.completionEl;
  root.empty();
  if (errorView(panel, root)) return;
  const view = panel.completionView ||= { page: 0, deleted: false };
  const account = panel.plugin.historyAccount(), history = H.buildHistory(account, panel.entries, panel.plugin.history.read());
  const heading = root.createDiv({ cls: "ml-completion-heading" }); heading.createEl("h2", { text: "时间轴" });
  const controls = heading.createDiv({ cls: "ml-completion-controls" });
  const deleted = H.activityRows(account, panel.plugin.history.read()).filter(r => r.deleted);
  const trash = button(controls, view.deleted ? "‹ 返回时间轴" : `已删除 ${deleted.length}`, () => { view.deleted = !view.deleted; view.page = 0; renderTimeline(panel, helpers); }, "ml-text-button ml-completion-trash");
  trash.setAttribute("aria-pressed", String(!!view.deleted));
  if (view.deleted) {
    const notes = new Map(panel.entries.map(n => [n.fm.bgm_id, n.fm]));
    view.page = Math.max(0, Math.min(view.page, Math.ceil(deleted.length / 12) - 1));
    const list = root.createEl("ol", { cls: "ml-history-events ml-completion-deleted", attr: { "aria-label": "已删除活动" } });
    for (const row of deleted.slice(view.page * 12, (view.page + 1) * 12)) {
      const fm = notes.get(row.subjectId), meta = fm ? panel.plugin.core.mediaInfo(fm) : { id: row.subject.type || 2 };
      const li = list.createEl("li", { cls: "ml-history-event is-deleted" });
      const body = li.createDiv({ cls: "ml-history-event-body" });
      const open = button(body, fm?.title || row.subject.title, () => panel.selectHistory(row.subjectId, row.id,
        { title: fm?.title || row.subject.title, cover: fm?.cover || "", mediaType: meta.id }, { deleted: true }), "ml-text-button ml-completion-deleted-title");
      open.dataset.historyEvent = String(row.id);
      body.createDiv({ text: `${summary(row, meta.id)} · ${Time.label(row.time)}`, cls: "ml-history-secondary" });
      const restore = button(li, "恢复", () => change(panel, row, { deleted: false }, "已恢复活动"), "ml-text-button ml-history-delete");
      restore.dataset.historyWrite = "true"; restore.disabled = !!panel.historyPending;
    }
    if (!deleted.length) root.createEl("p", { text: "没有已删除活动", cls: "ml-muted" });
    pager(root, deleted.length, view.page, 12, page => { view.page = page; renderTimeline(panel, helpers); scrollToTop(root); }, button);
    return;
  }
  const groups = H.timelineGroups(history.records), size = 2, pages = Math.max(1, Math.ceil(groups.length / size));
  view.page = Math.max(0, Math.min(view.page, pages - 1));
  const visible = groups.slice(view.page * size, (view.page + 1) * size);
  for (const group of visible) {
    const section = root.createEl("section", { cls: "ml-completion-group" }); section.dataset.completionGroup = group.key;
    section.createEl("h3", { text: group.title });
    const grid = section.createDiv({ cls: "ml-completion-posters" });
    for (const row of group.records) {
      const card = button(grid, "", () => panel.selectHistory(row.subjectId, row.eventId, row), "ml-completion-card");
      card.dataset.completionKey = row.key;
      card.setAttribute("aria-label", `${row.title}，${row.round}刷，打开对应活动`);
      cover(card, { title: row.title, cover: row.cover, bgm_id: row.subjectId }, panel);
      card.createEl("strong", { text: row.title });
      if (row.displayTime) card.createSpan({ text: row.displayTime.value.replace("T", " "), cls: "ml-completion-date" });
      const meta = card.createSpan({ cls: "ml-completion-meta" });
      const badge = meta.createSpan({ text: `${row.round}刷`, cls: "ml-completion-round" });
      badge.dataset.roundLevel = String(Math.min(5, row.round));
      if (row.rating) meta.createSpan({ text: `★ ${row.rating}`, cls: "ml-completion-rating" });
      if (row.sourceMissing) card.createSpan({ text: "本地保留", cls: "ml-muted" });
    }
  }
  if (!groups.length) { root.createEl("p", { text: "暂无记录", cls: "ml-muted" }); return; }
  const navigation = root.createDiv({ cls: "ml-history-pagination ml-completion-pagination", attr: { "aria-label": "按月份翻页" } });
  const move = page => { view.page = page; renderTimeline(panel, helpers); scrollToTop(root); };
  const prev = button(navigation, "← 较新月份", () => move(view.page - 1)); prev.disabled = view.page <= 0; prev.dataset.completionPage = "prev";
  navigation.createSpan({ text: visible.map(g => g.title).join(" — "), cls: "ml-completion-range" });
  const next = button(navigation, "较早月份 →", () => move(view.page + 1)); next.disabled = view.page >= pages - 1; next.dataset.completionPage = "next";
}

module.exports = { renderActivity, renderTimeline };
