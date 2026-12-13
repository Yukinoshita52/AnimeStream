"use strict";
const DAY = 86400000, OFFSET = 8 * 3600000;
function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
function state(value, now = Date.now()) {
  if (!validDate(value) || !Number.isFinite(now)) return "unknown";
  return value <= new Date(now + OFFSET).toISOString().slice(0, 10) ? "aired" : "upcoming";
}
function description(value, now = Date.now(), noun = "首播") {
  const kind = state(value, now);
  return kind === "unknown" ? `${noun}日期未提供` : `${value} · ${kind === "aired" ? `已到${noun}日` : `尚未${noun}`}`;
}
function midnightDelay(now = Date.now()) { return DAY - ((now + OFFSET) % DAY + DAY) % DAY + 20; }
function watch(items, { doc, current = () => true, now = Date.now, noun = "首播", setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer, stopped = false;
  const cleanup = () => { stopped = true; clearTimer(timer); doc.removeEventListener("visibilitychange", refresh); doc.defaultView.removeEventListener("focus", refresh); };
  function refresh() {
    clearTimer(timer); if (stopped) return; if (!current()) { cleanup(); return; }
    const time = now();
    for (const { control, date, label, hint } of items) {
      const kind = state(date, time), text = description(date, time, noun);
      control.dataset.airing = kind;
      control.classList.toggle("is-aired", kind === "aired"); control.classList.toggle("is-upcoming", kind === "upcoming");
      control.title = `${noun}：${text}`; control.setAttribute("aria-label", `${label}，${text}，${hint || "打开章节菜单"}`);
    }
    timer = setTimer(refresh, midnightDelay(time)); timer?.unref?.();
  }
  doc.addEventListener("visibilitychange", refresh); doc.defaultView.addEventListener("focus", refresh); refresh();
  return cleanup;
}
module.exports = { validDate, state, description, midnightDelay, watch };
