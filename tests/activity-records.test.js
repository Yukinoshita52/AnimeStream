"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const T = require("../timeline");
const seconds = date => Date.parse(date) / 1000;
const event = (id, date, cat = 4) => ({ id, createdAt: seconds(date), cat });
const account = (offset, events) => ({ offset, events: Object.fromEntries(events.map(e => [e.id, e])) });
const now = seconds("2026-10-25T04:00:00Z");

test("时间线按账号时区归日，与年度热力图保持相同计数", () => {
  for (const offset of [8, -8, 14, -12]) {
    const a = account(offset, [event(1, "2025-12-31T17:00:00Z"), event(2, "2026-01-01T03:00:00Z"), event(3, "2026-10-24T17:30:00Z")]);
    const records = T.activityRecords(a, 2026, now), grid = T.calendar(a, 2026, now);
    assert.equal(records.events.length, grid.total);
    for (const e of records.events) assert.equal(e.date, T.dayKey(e.createdAt, offset));
    assert.equal(records.events.find(e => e.id === 3).time, offset === 8 ? "01:30" : offset === -8 ? "09:30" : offset === 14 ? "07:30" : "05:30");
  }
});

test("时间线按时间倒序，同秒按 ID 倒序，不把未来日期计入", () => {
  const a = account(8, [event(1, "2026-10-24T00:00:00Z"), event(3, "2026-10-25T00:00:00Z"), event(2, "2026-10-25T00:00:00Z"), event(4, "2026-10-26T00:00:00Z")]);
  assert.deepEqual(T.activityRecords(a, 2026, now).events.map(e => e.id), [3, 2, 1]);
});

test("月份从最近月份倒序，当前年不展示未来月份，过去年度含空月份", () => {
  assert.deepEqual(T.activityRecords(null, 2026, now).months, Array.from({ length: 10 }, (_, i) => `2026-${String(10 - i).padStart(2, "0")}`));
  assert.equal(T.activityRecords(null, 2025, now).months.length, 12);
  assert.deepEqual(T.activityRecords(null, 2027, now).months, []);
  assert.deepEqual(T.activityRecords(null, 2026, seconds("2025-12-31T16:01:00Z")).months, ["2026-01"]);
});

test("日期和时间仅用于展示，不改动缓存对象或持久化字段", () => {
  const a = account(8, [event(1, "2026-10-25T00:30:00Z")]), before = JSON.stringify(a);
  const result = T.activityRecords(a, 2026, now);
  assert.equal(result.events[0].time, "08:30");
  result.events[0].cat = 3;
  assert.equal(JSON.stringify(a), before);
  assert.deepEqual(Object.keys(a.events[1]).sort(), ["cat", "createdAt", "id"]);
});

test("无缓存仍可浏览空月份，非法年份报错", () => {
  assert.deepEqual(T.activityRecords(null, 2026, now).events, []);
  for (const year of ["2026", 1969, 9999, NaN, 2026.5]) assert.throws(() => T.activityRecords(null, year, now), /年份无效/);
});
