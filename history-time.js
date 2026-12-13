"use strict";

const { offsetHours } = require("./timeline");

// Keep partial dates as partial dates. A sort key is not a fabricated viewing day.
function parseTime(value, offset = 8) {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2}))?)?)?$/.exec(value.trim());
  if (!m || +m[1] < 1 || m[2] && (+m[2] < 1 || +m[2] > 12) || m[4] && (+m[4] > 23 || +m[5] > 59)) return null;
  if (m[3]) {
    const d = new Date(0); d.setUTCFullYear(+m[1], +m[2] - 1, +m[3]); d.setUTCHours(0, 0, 0, 0);
    if (+m[3] < 1 || d.toISOString().slice(0, 10) !== `${m[1]}-${m[2]}-${m[3]}`) return null;
  }
  return { value: m[0], precision: m[4] ? "minute" : m[3] ? "day" : m[2] ? "month" : "year", offset: offsetHours(offset) };
}

function recordedTime(seconds, offset = 8) {
  return new Date((seconds + offsetHours(offset) * 3600) * 1000).toISOString().slice(0, 16);
}

function label(time) {
  return time.precision === "year" ? `${time.value} 年` : time.precision === "month" ? `${time.value}（月）` : time.value.replace("T", " ");
}

module.exports = { parseTime, recordedTime, label };
