"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const T = require("../timeline");
const identity = { id: 7, username: "alice", time_offset: 8, reg_time: "2020-01-01T00:00:00+08:00" };
const event = (id, date = "2024-02-29T12:00:00Z", cat = 3) => ({ id, uid: 7, createdAt: Date.parse(date) / 1000, cat, memo: { privateText: "不应持久化" } });
const account = () => T.newAccount(identity);
const opts = { delay: async () => {} };
const client = fn => ({ uid: 7, page: fn });

test("个人时间胶囊请求使用官方端点和游标，不发送 Token 或 Cookie", async () => {
  let request;
  const c = new T.TimelineClient("name with space", 7, async req => {
    request = req; return { status: 200, text: JSON.stringify([event(9)]) };
  });
  const rows = await c.page(10);
  assert.equal(new URL(request.url).pathname, "/p1/users/name%20with%20space/timeline");
  assert.equal(new URL(request.url).searchParams.get("until"), "10");
  assert.equal(new URL(request.url).searchParams.get("limit"), "20");
  assert.equal(request.headers.Authorization, undefined);
  assert.equal(request.headers.Cookie, undefined);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["cat", "createdAt", "id"]);
});

test("拒绝混入其他用户、重复 ID、倒退游标及非法时间戳", () => {
  for (const rows of [
    [{ ...event(9), uid: 8 }], [event(9), event(9)], [event(10)], [{ ...event(9), createdAt: "2024-01-01" }]
  ]) assert.throws(() => T.normalizePage(rows, 7, 10), /异常/);
  assert.throws(() => T.normalizePage({}, 7), /格式/);
});

test("服务端错误与 HTML 响应不会被当作历史结束，也不回显响应正文", async () => {
  for (const response of [{ status: 500, text: "private error" }, { status: 200, text: "<html>private</html>" }]) {
    const c = new T.TimelineClient("alice", 7, async () => response);
    await assert.rejects(c.page(), e => !e.message.includes("private"));
  }
});

test("历史补拉直到明确空页，短页仍继续，按 ID 去重", async () => {
  const a = account(), cursors = [];
  const pages = new Map([[null, [event(30), event(20)]], [20, [event(10)]], [10, []]]);
  const result = await T.syncTimeline(a, client(async until => { cursors.push(until); return pages.get(until); }), opts);
  assert.deepEqual(cursors, [null, 20, 10]);
  assert.equal(a.complete, true);
  assert.equal(Object.keys(a.events).length, 3);
  assert.equal(a.job, null);
  assert.equal(result.full, true);
  assert.equal(JSON.stringify(a).includes("不应持久化"), false);
});

test("失败保留检查点，重启后从失败页继续且不会重复计数", async () => {
  const a = account(); let saved;
  await assert.rejects(T.syncTimeline(a, client(async until => {
    if (until == null) return [event(30), event(20)];
    throw new Error("temporary failure");
  }), { ...opts, persist: async () => { saved = JSON.parse(JSON.stringify(a)); } }));
  assert.equal(a.job.until, 20);
  assert.equal(a.complete, false);
  const cursors = [];
  await T.syncTimeline(saved, client(async until => { cursors.push(until); return until === 20 ? [event(10)] : []; }), opts);
  assert.deepEqual(cursors, [20, 10]);
  assert.equal(saved.complete, true);
  assert.equal(Object.keys(saved.events).length, 3);
});

test("单页写盘失败回退内存游标，下次仍可读到同一页", async () => {
  const a = account(); let saves = 0;
  await assert.rejects(T.syncTimeline(a, client(async () => [event(10)]), { ...opts, persist: async () => {
    if (++saves === 2) throw new Error("disk full");
  } }));
  assert.equal(a.job.until, null);
  assert.equal(Object.keys(a.events).length, 0);
});

test("取消期间返回的数据不会推进检查点，分页上限标记为未完成", async () => {
  const a = account(); let stop = false;
  const result = await T.syncTimeline(a, client(async () => { stop = true; return [event(10)]; }),
    { ...opts, cancelled: () => stop });
  assert.equal(result.paused, true);
  assert.equal(a.job.until, null);
  assert.equal(Object.keys(a.events).length, 0);
  const b = account();
  await T.syncTimeline(b, client(async () => [event(10)]), { ...opts, maxPages: 1 });
  assert.equal(b.complete, false);
  assert.equal(b.job.until, 10);
});

test("增量刷新跨越离线期间的多页新记录，重叠记录不多计", async () => {
  const a = account();
  a.complete = true;
  a.events = Object.fromEntries([event(30), event(20), event(10)].map(e => [e.id, e]));
  const pages = new Map([[null, [event(60), event(50)]], [50, [event(40), event(30)]]]);
  await T.syncTimeline(a, client(async until => pages.get(until)), opts);
  assert.equal(a.complete, true);
  assert.equal(a.job, null);
  assert.equal(Object.keys(a.events).length, 6);
});

test("已更新胶囊替换日期，已删除记录只在成功扫描覆盖区间内清理", async () => {
  const a = account(); a.complete = true;
  a.events = Object.fromEntries([event(30), event(20), event(10)].map(e => [e.id, e]));
  await T.syncTimeline(a, client(async () => [event(40), event(20, "2024-03-01T00:00:00Z")]), opts);
  assert.equal(a.events[30], undefined);
  assert.ok(a.events[10]);
  assert.equal(T.dayKey(a.events[20].createdAt, 8), "2024-03-01");
});

test("重新核对全历史中途失败不清空旧记录，完成后才清理删除项", async () => {
  const a = account(); a.complete = true; a.events = { 30: event(30), 10: event(10) };
  await assert.rejects(T.syncTimeline(a, client(async until => {
    if (!until) return [event(30)];
    throw new Error("network");
  }), { ...opts, full: true }));
  assert.ok(a.events[10]);
  await T.syncTimeline(a, client(async () => []), opts);
  assert.equal(a.events[10], undefined);
  assert.ok(a.events[30]);
});

test("空账号可正确完成历史补拉，账号混用被拒绝", async () => {
  const a = account();
  await T.syncTimeline(a, client(async () => []), opts);
  assert.equal(a.complete, true);
  await assert.rejects(T.syncTimeline(a, { uid: 8 }, opts), /账号不一致/);
});

test("日界使用 Bangumi 时区而非运行电脑时区", () => {
  const timestamp = Date.parse("2024-01-01T16:30:00Z") / 1000;
  assert.equal(T.dayKey(timestamp, 8), "2024-01-02");
  assert.equal(T.dayKey(timestamp, -8), "2024-01-01");
  assert.equal(T.offsetHours(99), 8);
  assert.equal(T.offsetHours(0), 0);
});

test("闰年和跨年网格完整，未来不显示活动", () => {
  const a = account(); a.complete = true;
  a.events = { 1: event(1, "2024-02-29T00:00:00Z"), 2: event(2, "2024-12-31T00:00:00Z") };
  const grid = T.calendar(a, 2024, Date.parse("2024-03-01T00:00:00Z") / 1000);
  assert.equal(grid.cells.filter(c => !c.outside).length, 366);
  assert.equal(grid.cells.length % 7, 0);
  assert.equal(grid.cells.find(c => c.date === "2024-02-29").count, 1);
  assert.equal(grid.total, 1);
  assert.equal(grid.cells.find(c => c.date === "2024-12-31").future, true);
  assert.equal(T.calendar(a, 2023).cells.filter(c => !c.outside).length, 365);
});

test("年度统计、连续活跃天与固定粉色等级按胶囊数量计算", () => {
  const a = account(); a.complete = true;
  const counts = [1, 3, 0, 6, 10];
  let id = 1;
  counts.forEach((n, day) => {
    for (let i = 0; i < n; i++) { a.events[id] = event(id, `2024-01-0${day + 1}T00:00:00Z`, 4); id++; }
  });
  const grid = T.calendar(a, 2024, Date.parse("2025-01-01") / 1000);
  assert.equal(grid.total, 20);
  assert.equal(grid.activeDays, 4);
  assert.equal(grid.longestStreak, 2);
  assert.deepEqual(counts.map((_, day) => grid.cells.find(c => c.date === `2024-01-0${day + 1}`).level), [1, 2, 0, 3, 4]);
  assert.equal(grid.cells.find(c => c.date === "2024-01-05").categories[4], 10);
});

test("历史尚未补齐时不声称空格是零活动，年份包含注册年", () => {
  const a = account();
  const now = Date.parse("2024-06-01") / 1000;
  assert.equal(T.calendar(a, 2024, now).cells.some(c => c.known), false);
  assert.deepEqual(T.availableYears(a, now), [2024, 2023, 2022, 2021, 2020]);
});

test("缓存检查点可跨重启恢复，坏缓存不静默丢弃", () => {
  const a = account(); T.startJob(a); T.acceptPage(a, [event(10)]);
  const cache = JSON.parse(JSON.stringify({ version: 1, accounts: { 7: a }, bindings: { alice: "7" } }));
  assert.equal(T.validateCache(cache).accounts[7].job.until, 10);
  cache.accounts[7].events[10].id = 9;
  assert.throws(() => T.validateCache(cache), /缓存/);
});

function hybridClient({ apiTop = 10, webTop = 55, failPage, webCall = () => {} } = {}) {
  return new T.TimelineClient("alice", 7, async request => {
    const until = new URL(request.url).searchParams.get("until");
    const rows = Array.from({ length: apiTop }, (_, i) => event(apiTop - i))
      .filter(e => until == null || e.id < Number(until)).slice(0, 20);
    return { status: 200, text: JSON.stringify(rows) };
  }, { web: { page: async page => {
    webCall(page);
    if (page === failPage) throw new Error("web unavailable");
    const rows = Array.from({ length: webTop }, (_, i) => event(webTop - i)).slice((page - 1) * 20, page * 20);
    return { rows: T.normalizePage(rows, 7), nextPage: page * 20 < webTop ? page + 1 : null };
  } } });
}

test("上游 API 首屏陈旧时从网页跨页补齐，API 与 web 活动按 ID 只计一次", async () => {
  const a = account(); a.complete = true; a.events = { 10: event(10) };
  const pages = [];
  await T.syncTimeline(a, hybridClient({ webCall: page => pages.push(page) }), opts);
  assert.equal(Object.keys(a.events).length, 55);
  assert.deepEqual(pages, [1, 2, 3]);
  assert.equal(T.calendar(a, 2024).total, 55);
  assert.equal(a.job, null);
  await T.syncTimeline(a, hybridClient(), opts);
  assert.equal(Object.keys(a.events).length, 55, "重复刷新不丢失网页补齐的 API 活动，也不重复增加");
});

test("缺口补拉失败可从游标继续，重启客户端不跳过网页中间页", async () => {
  const a = account(); a.complete = true; a.events = { 10: event(10) };
  await assert.rejects(T.syncTimeline(a, hybridClient({ failPage: 2 }), opts));
  assert.equal(a.job.until, 36);
  const pages = [];
  await T.syncTimeline(a, hybridClient({ webCall: page => pages.push(page) }), opts);
  assert.equal(Object.keys(a.events).length, 55);
  assert.deepEqual(pages, [1, 2, 3]);
});

test("网页核对失败不把陈旧接口响应当作成功，不删除既有的新活动", async () => {
  const a = account(); a.complete = true; a.events = { 55: event(55), 10: event(10) };
  const before = JSON.stringify(a.events);
  await assert.rejects(T.syncTimeline(a, hybridClient({ failPage: 1 }), opts));
  assert.equal(JSON.stringify(a.events), before);
  assert.equal(a.job.until, null);
  assert.equal(a.lastSyncedAt, null);
});

test("接回 API 历史分页后不爬取旧网页，完整扫描后可再刷新头部", async () => {
  const a = account(), pages = [], c = hybridClient({ apiTop: 40, webTop: 45, webCall: p => pages.push(p) });
  await T.syncTimeline(a, c, opts);
  assert.equal(a.complete, true);
  assert.equal(Object.keys(a.events).length, 45);
  assert.deepEqual(pages, [1]);
  await T.syncTimeline(a, c, opts);
  assert.deepEqual(pages, [1, 1]);
  assert.equal(Object.keys(a.events).length, 45);
});

test("网页与 API 重叠时保留 API 精确时间和类别，不按来源排除记录", async () => {
  const c = new T.TimelineClient("alice", 7, async () => ({ status: 200, text: JSON.stringify([
    { ...event(2, "2024-03-01T00:00:35Z", 4), source: { name: "API" } }, event(1)
  ]) }), { web: { page: async () => ({ rows: [event(3, "2024-03-02T00:00:00Z", 4), event(2, "2024-03-01T00:00:00Z", 0)], nextPage: null }) } });
  const rows = await c.page();
  assert.deepEqual(rows.map(e => e.id), [3, 2, 1]);
  assert.equal(rows[1].createdAt, Date.parse("2024-03-01T00:00:35Z") / 1000);
  assert.equal(rows[1].cat, 4);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["cat", "createdAt", "id"]);
});

test("网页分页原地循环时停止，保留可恢复的检查点", async () => {
  const c = hybridClient(); c.web.page = async () => ({ rows: [event(55)], nextPage: 2 });
  await assert.rejects(c.page(), /未向前推进/);
});

test("网页绝对时间按账号时区解析，非法日期不回退为当前时间", () => {
  assert.equal(T.webTimestamp("2026-10-22 00:47", 8), Date.parse("2026-10-21T16:47:00Z") / 1000);
  assert.equal(T.dayKey(T.webTimestamp("2026-10-20 22:57", 8), 8), "2026-10-20");
  assert.equal(T.webTimestamp("2026-11-1 13:04", 8), Date.parse("2026-11-01T05:04:00Z") / 1000, "网页不补零的月日");
  assert.equal(T.webTimestamp("2026-1-9 9:05", 8), Date.parse("2026-01-09T01:05:00Z") / 1000, "网页不补零的月日时");
  for (const value of ["22小时前", "2026-02-30 12:01", "2026-10-22 24:01", "2026-10-22 10:99", "2026-2-30 12:01", "2026-13-1 12:00", "2026-11-1 13:4"]) {
    assert.throws(() => T.webTimestamp(value), /时间/);
  }
});
