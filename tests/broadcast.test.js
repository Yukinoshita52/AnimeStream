"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const B = require("../broadcast");

const entries = [
  { fm: { bgm_id: 1, subject_type: 2, status: "在看", title: "动画01" } },
  { fm: { bgm_id: 2, subject_type: 2, status: "在看", title: "动画02" } },
  { fm: { bgm_id: 3, subject_type: 2, status: "已看", title: "看过动画" } },
  { fm: { bgm_id: 4, subject_type: 1, status: "在读", title: "书籍" } },
  { fm: { bgm_id: 5, subject_type: 2, status: "在看", title: "旧作" } }
];
const calendar = () => Array.from({ length: 7 }, (_, i) => ({ weekday: { id: i + 1 }, items: i === 0 ? [{ id: 1, type: 2 }, { id: 2, type: 2 }, { id: 3, type: 2 }, { id: 4, type: 1 }] : [] }));
const legacyDetail = (id, time) => ({ id, updatedAt: 1, time, channel: "TOKYO MX", platform: "TV" });
function harness() {
  let now = Date.parse("2026-10-23T00:00:00Z"), disk = null, fail = "", changed = 0, writes = 0;
  const calls = [], logs = [];
  const service = new B.BroadcastService("memory", async options => {
    calls.push(options);
    if (fail === "calendar") throw new Error("network secret response body");
    return { status: 200, text: JSON.stringify(calendar()) };
  }, { now: () => now, io: {
    read: async () => { if (disk === null) throw Object.assign(new Error(), { code: "ENOENT" }); return disk; },
    write: async text => { if (fail === "disk") throw new Error("disk"); disk = text; writes++; }
  }, onChange: () => changed++, log: (...args) => logs.push(args) });
  return { service, calls, logs, get writes() { return writes; }, get changed() { return changed; }, get disk() { return disk; }, set disk(value) { disk = value; }, set fail(value) { fail = value; }, advance: ms => now += ms };
}

test("每日放送严格筛选在看动画，并将未列入的旧作分离", () => {
  const cache = { calendar: B.normalizeCalendar(calendar()), details: [legacyDetail(1, "25:00 JST"), legacyDetail(2, "23:00 JST")] };
  const result = B.week(entries, cache, Date.parse("2026-10-25T16:05:00Z"));
  assert.equal(result.tracked, 3); assert.equal(result.scheduled, 2);
  assert.deepEqual(result.days[0].rows.map(r => r.note.fm.bgm_id), [1, 2]);
  assert.deepEqual(result.unlisted.map(n => n.fm.bgm_id), [5]);
  assert.equal(result.days[0].today, true); assert.equal(result.days[0].date, "2026-10-26");
  assert.equal(result.days[6].date, "2026-11-01");
  assert.equal(B.week(entries.map(n => ({ fm: { ...n.fm, status: "已看" } })), cache).scheduled, 0);
});

test("星期不得从首播日期推算；多日去重与 UTC+8 闰年日期正确", () => {
  const days = calendar(); days[1].items.push({ id: 1, type: 2 }, { id: 1, type: 2 });
  const data = B.week(entries, { calendar: B.normalizeCalendar(days), details: [] });
  assert.equal(data.scheduled, 2); assert.equal(data.days[1].rows.length, 1);
  assert.equal(data.days[0].rows[0].detail, undefined);
  const leap = B.week(entries, { calendar: [], details: [] }, Date.parse("2024-02-29T12:00:00Z"));
  assert.equal(leap.days[3].date, "2024-02-29"); assert.equal(leap.days[6].date, "2024-03-03");
});

test("异常星期、条目与旧缓存拒绝，完整空表仍然有效", () => {
  assert.throws(() => B.normalizeCalendar([]));
  const days = calendar(); days[6].weekday.id = 1; assert.throws(() => B.normalizeCalendar(days));
  const bad = calendar(); bad[0].items.push({ id: -1, type: 2 }); assert.throws(() => B.normalizeCalendar(bad));
  assert.throws(() => B.validateCache({ version: 1, updatedAt: 1, calendar: [{ id: 1, weekday: 8 }], details: [] }));
  assert.throws(() => B.validateCache({ version: 1, updatedAt: 1, calendar: [], details: [{ id: 1, updatedAt: 1, time: 23, channel: "", platform: "" }] }));
  const empty = calendar().map(d => ({ ...d, items: [] })); assert.deepEqual(B.normalizeCalendar(empty), []);
});

test("只读获取一次公共放送表，缓存重载且不改收藏", async () => {
  const h = harness(), before = JSON.stringify(entries);
  await h.service.load(); await h.service.refresh(entries);
  assert.equal(h.calls.length, 1); assert.equal(h.writes, 1); assert.equal(h.changed, 2);
  assert.equal(h.service.error, ""); assert.equal(h.service.loading, false);
  assert.equal(JSON.stringify(entries), before);
  assert.ok(h.calls.every(c => c.method === "GET" && !Object.hasOwn(c.headers, "Authorization") && !Object.hasOwn(c, "body")));
  assert.ok(h.calls.every(c => c.url === "https://api.bgm.tv/calendar"));
  const restored = harness(); restored.disk = h.disk; await restored.service.load();
  assert.deepEqual(restored.service.data, h.service.data);
  assert.equal(JSON.stringify(h.service.data).includes("动画一"), false);
});

test("按小时刷新公共表，反复打开合并，手动刷新强制更新", async () => {
  const h = harness();
  const one = h.service.refresh(entries), two = h.service.refresh(entries);
  assert.equal(one, two); await one;
  await h.service.refresh(entries); assert.equal(h.calls.length, 1);
  h.advance(B.CALENDAR_TTL); await h.service.refresh(entries); assert.equal(h.calls.length, 2);
  await h.service.refresh(entries, { force: true }); assert.equal(h.calls.length, 3);
  await h.service.refresh([],{ force: true }); assert.equal(h.calls.length, 3);
});

test("更新失败保留完整缓存，冷却后还会尝试，手动刷新绕过冷却", async () => {
  const h = harness(); await h.service.refresh(entries); const previous = h.disk;
  h.fail = "calendar"; h.advance(B.CALENDAR_TTL); await h.service.refresh(entries);
  assert.equal(h.disk, previous); assert.equal(JSON.stringify(h.service.data), previous); assert.ok(h.service.error);
  const n = h.calls.length; await h.service.refresh(entries); assert.equal(h.calls.length, n);
  h.advance(B.RETRY_DELAY); await h.service.refresh(entries); assert.equal(h.calls.length, n + 1);
  h.fail = ""; await h.service.refresh(entries, { force: true }); assert.equal(h.service.error, "");
  assert.ok(h.logs.every(args => !JSON.stringify(args).includes("secret response body")));
});

test("旧版资料缓存可读，刷新不再获取逐部资料；新在看条目直接与缓存相交", async () => {
  const h = harness();
  h.disk = JSON.stringify({ version: 1, updatedAt: 1, calendar: B.normalizeCalendar(calendar()), details: [legacyDetail(1, "25:00 JST")] });
  await h.service.load();
  assert.equal(h.service.data.details.length, 1);
  await h.service.refresh(entries);
  assert.equal(h.calls.length, 1); assert.equal(h.service.data.details.length, 0);
  const followed = entries.map(n => ({ fm: { ...n.fm, status: "已看" } })); followed[2].fm.status = "在看";
  await h.service.refresh(followed);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(B.week(followed, h.service.data).days[0].rows.map(r => r.note.fm.bgm_id), [3]);
});

test("缓存写入失败不推进状态，损坏缓存可重新获取", async () => {
  const h = harness(); h.fail = "disk"; await h.service.refresh(entries);
  assert.equal(h.service.data.updatedAt, 0); assert.equal(h.disk, null); assert.ok(h.service.error);
  h.disk = "broken cache"; await h.service.load(); assert.match(h.service.error, /缓存/);
  h.fail = ""; await h.service.refresh(entries, { force: true }); assert.equal(h.service.error, "");
});

test("卸载期间完成的请求不保存或更新界面", async () => {
  let release, writes = 0, changed = 0;
  const gate = new Promise(resolve => release = resolve);
  const service = new B.BroadcastService("memory", async () => { await gate; return { status: 200, text: JSON.stringify(calendar()) }; }, {
    io: { write: async () => writes++ }, onChange: () => changed++
  });
  const task = service.refresh(entries); service.dispose(); release(); await task;
  assert.equal(writes, 0); assert.equal(changed, 1); assert.equal(service.data.updatedAt, 0);
});
