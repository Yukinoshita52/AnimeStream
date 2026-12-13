"use strict";

const B = require("./broadcast");
function render(panel, { button, cover }) {
  const { plugin, broadcastEl: el } = panel, service = plugin.broadcast;
  if (!service || panel.disposed || panel.screen !== "broadcast") return;
  const scroll = el.scrollTop, focusDay = el.contains(el.ownerDocument.activeElement) ? el.ownerDocument.activeElement.dataset.weekday : null;
  const data = B.week(panel.entries, service.data);
  const selected = panel.broadcastDay || data.days.find(day => day.today).weekday;
  el.empty();
  const heading = el.createDiv({ cls: "ml-broadcast-heading" });
  heading.createEl("h2", { text: "每日放送" });
  heading.createSpan({ text: `${data.days[0].date.slice(5).replace("-", ".")} — ${data.days[6].date.slice(5).replace("-", ".")}`, cls: "ml-broadcast-range" });
  if (!data.tracked) {
    el.createDiv({ text: "还没有在看的动画", cls: "ml-empty" });
    return;
  }
  if (!service.data.updatedAt) {
    el.createDiv({ text: service.loading ? "正在获取放送表…" : "暂无放送缓存，可在插件设置中刷新。", cls: "ml-broadcast-placeholder", attr: { role: "status" } });
    return;
  }
  const week = el.createDiv({ cls: "ml-broadcast-week" });
  const stacks = week.createDiv({ cls: "ml-broadcast-stacks" });
  for (const day of data.days) {
    const column = stacks.createEl("section", { cls: `ml-broadcast-column${day.rows.length ? " has-works" : ""}${selected === day.weekday ? " is-selected" : ""}`, attr: { "aria-label": `${day.name} ${day.date}放送` } });
    for (const { note } of day.rows) {
      const title = note.fm.title || String(note.fm.bgm_id);
      const card = button(column, "", () => panel.selectBroadcast(note.fm.bgm_id), "ml-broadcast-card");
      card.dataset.subjectId = String(note.fm.bgm_id);
      card.setAttribute("aria-label", `查看${title}`);
      cover(card, note.fm, panel);
      card.createSpan({ text: title, cls: "ml-broadcast-title" });
    }
    if (!day.rows.length) column.createEl("p", { text: `${day.name}暂无已追番剧放送`, cls: "ml-broadcast-none" });
  }
  const axis = week.createEl("nav", { cls: "ml-broadcast-axis", attr: { "aria-label": "放送日期" } });
  const choose = day => { panel.broadcastDay = day; panel.renderBroadcast(); };
  for (const day of data.days) {
    const tab = button(axis, "", () => choose(day.weekday), `ml-broadcast-day${day.today ? " is-today" : ""}`);
    tab.dataset.weekday = String(day.weekday);
    tab.setAttribute("aria-pressed", String(selected === day.weekday));
    tab.setAttribute("aria-label", `${day.name} ${day.date}${day.today ? " 今天" : ""}`);
    if (day.today) tab.setAttribute("aria-current", "date");
    tab.createSpan({ cls: "ml-broadcast-node", attr: { "aria-hidden": "true" } });
    tab.createSpan({ text: day.name });
    tab.createEl("small", { text: day.today ? "今天" : day.date.slice(5) });
    tab.addEventListener("keydown", event => {
      const next = { ArrowLeft: (day.weekday + 5) % 7 + 1, ArrowRight: day.weekday % 7 + 1, Home: 1, End: 7 }[event.key];
      if (!next) return;
      event.preventDefault(); choose(next);
      el.querySelector(`[data-weekday="${next}"]`)?.focus({ preventScroll: true });
    });
  }
  el.scrollTop = scroll;
  if (focusDay) el.querySelector(`[data-weekday="${focusDay}"]`)?.focus({ preventScroll: true });
}
module.exports = { render };
