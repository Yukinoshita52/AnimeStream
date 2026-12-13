"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const D = require("../activity-detail"), T = require("../timeline");
const subject = { id: 27364, name: "氷菓", nameCN: "冰菓", type: 2, images: { large: "private image" }, info: "不保存" };
const episode = { id: 152245, subjectID: 27364, sort: 3, type: 0, name: "日文标题", nameCN: "中文章节名", desc: "不保存章节全文" };
const row = (id, cat, type, memo) => ({ id, uid: 7, cat, type, memo, createdAt: 1700000000, source: { name: "API", secret: "private source" } });

test("保留单集看过、想看、抛弃的作品与章节，优先中文", () => {
  for (const [type, action] of [[1, "想看"], [2, "看过"], [3, "抛弃"]]) {
    const e = T.normalizePage([row(1, 4, type, { progress: { single: { subject, episode } } })], 7)[0];
    assert.equal(D.describe(e).summary, `${action}《冰菓》第 3 集`);
    assert.equal(D.describe(e).secondary, "中文章节名");
    const json = JSON.stringify(e);
    for (const absent of ["private image", "不保存", "private source", "memo", "images"]) assert.equal(json.includes(absent), false);
    assert.deepEqual(Object.keys(e.detail.episode).sort(), ["id", "sort", "title", "type"]);
  }
});

test("收藏类型与评分、吐槽快照保留，批量收藏仍只计一条", () => {
  for (const [type, action] of [[2, "想看"], [6, "看过"], [10, "在看"], [13, "搁置"], [14, "抛弃"]]) {
    const e = T.normalizePage([row(1, 3, type, { subject: [{ subject, rate: 10, comment: "当时的吐槽" }] })], 7)[0];
    assert.equal(D.describe(e).summary, `将《冰菓》标记为${action}`);
    assert.equal(D.describe(e).secondary, "评分 10 / 10 · 当时的吐槽");
  }
  const events = T.normalizePage([row(1, 3, 5, { subject: [{ subject: { ...subject, type: 1 } }, { subject: { ...subject, id: 2, nameCN: "另一本书" } }] })], 7);
  assert.equal(events.length, 1); assert.match(D.describe(events[0]).summary, /另一本书/);
  assert.equal(D.describe(events[0]).secondary, "");
});

test("批量进度只展示服务端明确给出的计数，不推测章节编号或零值", () => {
  const e = T.normalizePage([row(1, 4, 0, { progress: { batch: { subject, epsUpdate: 12, epsTotal: "24" } } })], 7)[0];
  assert.equal(D.describe(e).summary, "更新《冰菓》进度：已看 12 话");
  assert.equal(e.detail.episode, undefined);
  const book = T.normalizePage([row(1, 4, 0, { progress: { batch: { subject: { ...subject, type: 1 }, epsUpdate: 0, volsUpdate: 3 } } })], 7)[0];
  assert.equal(D.describe(book).summary, "更新《冰菓》进度：已读 0 话 / 已读 3 卷");
  const music = T.normalizePage([row(1, 4, 0, { progress: { batch: { subject: { ...subject, type: 3 }, epsUpdate: 5 } } })], 7)[0];
  assert.equal(D.describe(music).summary, "更新《冰菓》进度：已听 5 曲");
});

test("特别篇和无中文的章节可识别，错作品的章节不串入", () => {
  const make = e => T.normalizePage([row(1, 4, 2, { progress: { single: { subject, episode: e } } })], 7)[0];
  assert.equal(D.describe(make({ ...episode, sort: 13.5, type: 1, nameCN: "" })).summary, "看过《冰菓》特别篇 13.5");
  assert.equal(D.describe(make({ ...episode, nameCN: "" })).secondary, "日文标题");
  assert.equal(make({ ...episode, subjectID: 999 }).detail.episode, undefined);
  assert.equal(D.normalize({ version: 1, action: "看过", subjects: [{ id: 1, nameCN: " ", name: "原名" }] }).subjects[0].title, "原名");
});

test("未知类型和缺少详情仍保留计数，状态正文受长度限制", () => {
  const rows = T.normalizePage([row(1, 99, 8, { unexpected: "秘密" }), row(2, 4, 2, { progress: {} }), row(3, 5, 1, { status: { tsukkomi: "a".repeat(5000) } })], 7);
  assert.equal(rows.length, 3); assert.equal(rows.find(e => e.id === 1).detail, undefined);
  assert.match(D.describe(rows.find(e => e.id === 2)).summary, /暂不可用/);
  assert.equal(rows.find(e => e.id === 3).detail.text.length, 1000);
});

test("缓存详情规范化只允许有限字段，特殊文本作为字面值保留", () => {
  const d = D.normalize({ version: 1, action: "看过", subjects: [{ id: 1, title: '<img src=x onerror="bad()">', evil: "x" }], episode: { ...episode, sort: NaN }, token: "secret", note: "\u0000text\nline" });
  assert.equal(d.subjects[0].title, '<img src=x onerror="bad()">');
  assert.equal(d.episode.sort, undefined);
  assert.equal(d.note, "text line");
  assert.equal(JSON.stringify(d).includes("secret"), false);
  assert.equal(D.normalize({ version: 42, action: "看过" }), null);
  assert.match(D.describe({ cat: 3, detail: { version: 1, action: "看过", subjects: [], subjectCount: 2 } }).summary, /作品信息暂不可用/);
});

test("全历史详情补全失败可续传，只有完整成功才记录完成版本", async () => {
  const a = T.newAccount({ id: 7, username: "alice" }); a.complete = true;
  a.events = { 30: { id: 30, cat: 4, createdAt: 1700000000 }, 10: { id: 10, cat: 3, createdAt: 1600000000 } };
  const c = { uid: 7, page: async until => {
    if (until == null) return [row(30, 4, 2, { progress: { single: { subject, episode } } })];
    throw new Error("network failure");
  } };
  const options = { full: true, details: true, delay: async () => {} };
  await assert.rejects(T.syncTimeline(a, c, options));
  assert.equal(a.job.until, 30); assert.equal(a.detailsVersion, undefined);
  assert.ok(a.events[30].detail); assert.ok(a.events[10]);
  const cache = T.validateCache(JSON.parse(JSON.stringify({ version: 1, bindings: { alice: "7" }, accounts: { 7: a } })));
  const resumed = cache.accounts[7], cursors = [];
  await T.syncTimeline(resumed, { uid: 7, page: async until => {
    cursors.push(until); return until === 30 ? [row(10, 3, 6, { subject: [{ subject }] })] : [];
  } }, options);
  assert.deepEqual(cursors, [30, 10]); assert.equal(resumed.detailsVersion, D.VERSION);
  assert.equal(Object.keys(resumed.events).length, 2); assert.ok(resumed.events[10].detail);
});

test("元数据刷新不擦除已补全详情，重复更新不会增加活动数", () => {
  const a = T.newAccount({ id: 7, username: "alice" });
  T.startJob(a); T.acceptPage(a, [row(1, 4, 2, { progress: { single: { subject, episode } } })]); T.acceptPage(a, []);
  const before = JSON.stringify(a.events[1].detail);
  T.startJob(a); T.acceptPage(a, [{ id: 1, cat: 4, uid: 7, createdAt: 1700000000 }]);
  assert.equal(JSON.stringify(a.events[1].detail), before); assert.equal(Object.keys(a.events).length, 1);
});

test("API 与网页重叠优先接口操作和精确时间，仅在缺少作品时复用网页名称", async () => {
  const c = new T.TimelineClient("alice", 7, async () => ({ status: 200, text: JSON.stringify([row(1, 3, 10, {})]) }), {
    web: { page: async () => ({ rows: [{ id: 1, cat: 4, createdAt: 1600000000, detail: D.fromApi(row(1, 4, 2, { progress: { single: { subject, episode } } })) }], nextPage: null }) }
  });
  const e = (await c.page())[0];
  assert.equal(e.createdAt, 1700000000); assert.equal(e.cat, 3);
  assert.equal(D.describe(e).summary, "将《冰菓》标记为在看");
  assert.equal(e.detail.episode, undefined);
});
