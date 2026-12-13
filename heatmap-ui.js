"use strict";

const Details = require("./activity-detail");

const TITLES = { 1: "日常动态", 2: "维基编辑", 3: "收藏记录", 4: "进度记录", 5: "状态与吐槽", 6: "日志", 7: "目录记录", 8: "人物记录", 9: "天窗记录" };
const ICONS = { 1: "circle", 2: "pencil", 3: "bookmark", 4: "circle-check", 5: "message-circle", 6: "notebook-pen", 7: "list", 8: "user", 9: "calendar" };

function button(parent, text, action, cls = "ml-activity-button", key) {
  const el = parent.createEl("button", { text, cls });
  el.type = "button";
  if (key) el.dataset.focusKey = key;
  el.addEventListener("click", action);
  return el;
}

class Heatmap {
  constructor(plugin, el, { setIcon } = {}) {
    Object.assign(this, { plugin, el, setIcon, year: null, month: null, date: null, uid: null });
    this.pages = new Map(); this.expanded = new Map(); this.disposed = false;
    this.window = el.ownerDocument.defaultView;
    const Observer = this.window.ResizeObserver;
    if (Observer) this.observer = new Observer(() => {
      if (this.layoutFrame != null || this.disposed) return;
      this.layoutFrame = this.window.requestAnimationFrame(() => { this.layoutFrame = null; this.layoutCalendar(); });
    });
    el.addClass("ml-activity");
  }
  dispose() {
    this.disposed = true; this.observer?.disconnect();
    if (this.layoutFrame != null) this.window.cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = null;
  }
  icon(parent, name, cls) {
    const el = parent.createSpan({ cls, attr: { "aria-hidden": "true" } });
    this.setIcon?.(el, name); return el;
  }
  focusKey() {
    const active = this.el.ownerDocument.activeElement;
    return this.el.contains(active) ? active.dataset?.focusKey : null;
  }
  restoreFocus(key) {
    if (!key || this.el.closest("[hidden]")) return;
    [...this.el.querySelectorAll("[data-focus-key]")].find(el => el.dataset.focusKey === key)?.focus({ preventScroll: true });
  }
  rememberGroups() {
    for (const group of this.el.querySelectorAll("details[data-category]")) this.expanded.set(Number(group.dataset.category), group.open);
  }
  resetRange() { this.date = null; this.pages.clear(); }
  selectDate(date) {
    this.date = date; this.month = date.slice(0, 7); this.pages.clear();
    this.render(); this.restoreFocus(`day:${date}`);
  }
  render() {
    if (this.disposed) return;
    const focus = this.focusKey();
    this.rememberGroups(); this.observer?.disconnect();
    const p = this.plugin, T = p.timeline, account = p.activityAccount();
    const uid = account ? `${account.uid}:${account.username}` : `unbound:${p.settings.username || ""}`;
    if (this.uid !== uid) {
      this.uid = uid; this.year = null; this.month = null; this.date = null;
      this.pages.clear(); this.expanded.clear();
    }
    const years = T.availableYears(account);
    if (!years.includes(this.year)) this.year = years[0];
    this.account = account;
    this.calendar = T.calendar(account, this.year);
    this.records = T.activityRecords(account, this.year);
    if (!this.records.months.includes(this.month)) this.month = this.records.months[0] || `${this.year}-01`;
    if (this.date && !this.date.startsWith(`${this.year}-`)) this.date = null;
    this.el.empty();
    const layout = this.el.createDiv({ cls: "ml-activity-layout" });
    const main = layout.createDiv({ cls: "ml-activity-main" });
    const title = main.createEl("h2", { cls: "ml-activity-title" });
    title.createSpan({ text: `${this.year} 年共 ` });
    title.createSpan({ text: `${this.calendar.total.toLocaleString()} 条活动`, cls: "ml-activity-total" });
    if (!account?.complete) title.createSpan({ text: "暂计", cls: "ml-activity-partial", attr: { title: "历史尚未补齐，当前统计仅包含已载入的活动。补拉状态可在插件设置查看。" } });
    this.graph = main.createEl("section", { cls: "ml-activity-graph", attr: { "aria-label": `${this.year} 年活动热力图` } });
    this.maps = this.graph.createDiv({ cls: "ml-activity-maps" });
    const footer = this.graph.createDiv({ cls: "ml-activity-footer" });
    footer.createSpan({ text: `活跃 ${this.calendar.activeDays} 天 · 最长连续 ${this.calendar.longestStreak} 天`, cls: "ml-activity-stats" });
    const legend = footer.createDiv({ cls: "ml-activity-legend", attr: { "aria-label": "颜色依次代表 0、1 至 2、3 至 5、6 至 9、10 条及以上活动" } });
    legend.createSpan({ text: "少" });
    for (let level = 0; level <= 4; level++) legend.createSpan({ cls: `ml-activity-swatch ml-activity-level-${level}`, attr: { "aria-hidden": "true" } });
    legend.createSpan({ text: "多" });
    const username = account?.username || p.settings.username;
    if (username) {
      const link = footer.createEl("a", { cls: "ml-activity-source", attr: { href: `https://bgm.tv/user/${encodeURIComponent(username)}/timeline`, target: "_blank", rel: "noopener noreferrer", "aria-label": "打开 Bangumi 时光胶囊", title: "打开 Bangumi 时光胶囊" } });
      this.icon(link, "external-link", "ml-icon");
    }
    this.timelineEl = main.createEl("section", { cls: "ml-activity-records", attr: { "aria-label": "月度活动时间线" } });
    const nav = layout.createEl("nav", { cls: "ml-activity-years", attr: { "aria-label": "活动年份" } });
    for (const year of years) {
      const item = button(nav, String(year), () => {
        this.year = year; this.month = null; this.resetRange(); this.render();
      }, "ml-activity-year", `year:${year}`);
      item.dataset.year = String(year); item.setAttribute("aria-label", `查看 ${year} 年`);
      item.setAttribute("aria-pressed", String(year === this.year));
    }
    this.renderTimeline(); this.mapMode = null; this.layoutCalendar();
    this.observer?.observe(this.graph); this.restoreFocus(focus);
  }
  layoutCalendar() {
    if (this.disposed || !this.graph) return;
    const mode = this.graph.clientWidth > 0 && this.graph.clientWidth < 600 ? "quarters" : "year";
    if (mode !== this.mapMode) {
      const focus = this.focusKey(); this.mapMode = mode; this.maps.empty();
      const step = mode === "year" ? this.calendar.weeks : 14;
      for (let first = 0; first < this.calendar.weeks; first += step) this.buildMap(first, Math.min(first + step, this.calendar.weeks));
      this.restoreFocus(focus);
    }
    for (const map of this.maps.children) {
      const grid = map.querySelector(".ml-activity-grid");
      if (!grid.clientWidth) continue;
      const weeks = Number(map.style.getPropertyValue("--ml-weeks"));
      const side = (grid.getBoundingClientRect().width - (weeks - 1) * 2) / weeks;
      const previous = parseFloat(map.style.getPropertyValue("--ml-cell") || "0");
      if (side > 0 && Math.abs(side - previous) > .01) map.style.setProperty("--ml-cell", `${side.toFixed(4)}px`);
    }
  }
  buildMap(first, last) {
    const calendar = this.calendar;
    const chart = this.maps.createDiv({ cls: "ml-activity-calendar" });
    chart.style.setProperty("--ml-weeks", String(last - first));
    const months = chart.createDiv({ cls: "ml-activity-months", attr: { "aria-hidden": "true" } });
    for (const month of calendar.months.filter(m => m.column > first && m.column <= last)) months.createSpan({ text: `${month.month}月` }).style.gridColumn = String(month.column - first);
    const week = chart.createDiv({ cls: "ml-activity-weekdays", attr: { "aria-hidden": "true" } });
    for (const label of ["", "一", "", "三", "", "五", ""]) week.createSpan({ text: label });
    const grid = chart.createDiv({ cls: "ml-activity-grid", attr: { role: "group", "aria-label": `${this.year} 年每日时光胶囊活动` } });
    const focusDate = this.date || calendar.cells.filter(c => !c.outside && !c.future).at(-1)?.date;
    for (const cell of calendar.cells.slice(first * 7, last * 7)) {
      if (cell.outside || cell.future) { grid.createSpan({ cls: "ml-activity-blank", attr: { "aria-hidden": "true" } }); continue; }
      const description = `${cell.date}：${cell.count} 条活动${!cell.known ? "（历史尚未补齐）" : ""}`;
      const day = button(grid, "", () => this.selectDate(cell.date), `ml-activity-day ml-activity-level-${cell.level}${!cell.known && !cell.count ? " is-unknown" : ""}${this.date === cell.date ? " is-selected" : ""}`, `day:${cell.date}`);
      day.dataset.date = cell.date; day.dataset.count = String(cell.count);
      day.title = description; day.setAttribute("aria-label", description);
      day.setAttribute("aria-pressed", String(this.date === cell.date)); day.tabIndex = cell.date === focusDate ? 0 : -1;
      day.addEventListener("keydown", event => {
        const step = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key];
        if (step == null) return;
        event.preventDefault();
        const target = new Date(Date.parse(cell.date + "T00:00:00Z") + step * 86400000).toISOString().slice(0, 10);
        const next = this.el.querySelector(`[data-date="${target}"]`);
        if (next) { day.tabIndex = -1; next.tabIndex = 0; next.focus(); }
      });
    }
  }
  renderTimeline() {
    if (this.disposed || !this.timelineEl) return;
    const focus = this.focusKey(); this.rememberGroups(); this.timelineEl.empty();
    const heading = this.timelineEl.createDiv({ cls: "ml-activity-record-heading" });
    heading.createEl("h2", { text: "活动记录" });
    if (this.date) button(heading, "返回整月", () => { this.resetRange(); this.render(); }, "ml-activity-clear", "clear-date");
    const period = this.timelineEl.createDiv({ cls: "ml-activity-period" });
    period.createEl("h3", { text: `${this.year} 年 ${Number(this.month.slice(5))} 月${this.date ? ` ${Number(this.date.slice(-2))} 日` : ""}` });
    period.createSpan();
    const events = this.records.events.filter(e => this.date ? e.date === this.date : e.date.startsWith(this.month));
    const groups = new Map();
    for (const event of events) { if (!groups.has(event.cat)) groups.set(event.cat, []); groups.get(event.cat).push(event); }
    if (this.date) this.timelineEl.createDiv({ cls: "ml-activity-day-detail", text: `${events.length} 条活动${[...groups].sort((a, b) => a[0] - b[0]).map(([cat, items]) => ` · ${this.plugin.timeline.CATEGORIES[cat] || "其他"} ${items.length}`).join("")}`, attr: { role: "status", "aria-live": "polite" } });
    const timeline = this.timelineEl.createDiv({ cls: "ml-activity-timeline" });
    if (!events.length) {
      const text = !this.plugin.settings.username ? "请先在插件设置填写 Bangumi 账号。" : !this.account ? "尚无本地活动，请在插件设置刷新。" : this.account.complete ? "这段时间没有活动记录。" : "这段时间尚无已载入的活动记录。";
      timeline.createEl("p", { cls: "ml-activity-empty", text });
    }
    for (const [cat, items] of [...groups].sort((a, b) => b[1].length - a[1].length || a[0] - b[0])) this.renderGroup(timeline, cat, items, events.length);
    const pager = this.timelineEl.createEl("nav", { cls: "ml-activity-month-pager", attr: { "aria-label": "活动月份" } });
    const choices = this.records.months, index = choices.indexOf(this.month);
    const older = button(pager, "较早月份", () => this.changeMonth(1), "ml-activity-month-step", "month:older");
    older.disabled = index < 0 || index === choices.length - 1;
    pager.createSpan({ text: `${this.year} 年 ${Number(this.month.slice(5))} 月` });
    const newer = button(pager, "较新月份", () => this.changeMonth(-1), "ml-activity-month-step", "month:newer");
    newer.disabled = index <= 0; this.restoreFocus(focus);
  }
  renderGroup(parent, cat, items, total) {
    const details = parent.createEl("details", { cls: "ml-activity-group" });
    details.dataset.category = String(cat); details.open = this.expanded.get(cat) ?? true;
    const summary = details.createEl("summary"); summary.dataset.focusKey = `group:${cat}`;
    this.icon(summary, ICONS[cat] || "circle", "ml-activity-node");
    summary.createSpan({ text: `${items.length} 条${TITLES[cat] || "其他活动记录"}`, cls: "ml-activity-group-title" });
    const share = summary.createSpan({ cls: "ml-activity-share", attr: { title: `占这段时间活动的 ${Math.round(items.length / total * 100)}%`, "aria-hidden": "true" } });
    share.createSpan().style.width = `${items.length / total * 100}%`;
    this.icon(summary, "chevron-down", "ml-activity-chevron");
    const rows = items;
    const pages = Math.max(1, Math.ceil(rows.length / 4)), page = Math.max(1, Math.min(this.pages.get(cat) || 1, pages));
    this.pages.set(cat, page);
    const body = details.createDiv({ cls: "ml-activity-group-dates" });
    for (const row of rows.slice((page - 1) * 4, page * 4)) {
      const el = body.createDiv({ cls: "ml-activity-date-row ml-activity-event-row" });
      el.dataset.eventId = String(row.id);
      const time = this.date ? el.createSpan({ cls: "ml-activity-event-time" }) : button(el, "", () => this.selectDate(row.date), "ml-activity-event-time", `record:${cat}:${row.id}`);
      if (!this.date) time.createSpan({ text: row.date, cls: "ml-activity-record-date" });
      time.createSpan({ text: row.time, cls: this.date ? "ml-activity-record-date" : "ml-activity-record-time" });
      time.title = `${row.date} ${row.time}`;
      if (!this.date) time.setAttribute("aria-label", `查看 ${row.date} 的活动`);
      const content = el.createDiv({ cls: "ml-activity-event-content" }), description = Details.describe(row);
      if (!row.detail && this.account?.detailsVersion === this.plugin.timeline.DETAILS_VERSION) description.summary = "活动详情暂不可用";
      content.createSpan({ cls: "ml-activity-event-summary", text: description.summary });
      if (description.secondary) content.createSpan({ cls: "ml-activity-event-secondary", text: description.secondary });
    }
    if (pages > 1) {
      const pager = body.createDiv({ cls: "ml-activity-group-pager" });
      for (const [text, step] of [["上一页", -1], ["下一页", 1]]) {
        const control = button(pager, text, () => { this.pages.set(cat, page + step); this.renderTimeline(); }, "ml-activity-page-step", `page:${cat}:${step}`);
        control.disabled = step < 0 ? page === 1 : page === pages;
      }
      pager.createSpan({ text: `${page} / ${pages}` });
    }
  }
  changeMonth(step) {
    const choices = this.records.months, next = choices[choices.indexOf(this.month) + step];
    if (!next) return;
    this.month = next; this.resetRange(); this.render();
  }
}

module.exports = { Heatmap };
