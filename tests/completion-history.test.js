"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const H = require("../completion-history");
const make = (id, action = "看过", subjects = [{ id: 42, title: "原名", type: 2 }], extra = {}) =>
  ({ id, createdAt: id, cat: 3, detail: { version: 1, action, subjects, ...extra } });
const account = events => ({ uid: 7, offset: 8, complete: true, detailsVersion: 1, events: Object.fromEntries(events.map(e => [e.id, e])) });

test("每次不同 ID 的整部看过都增加一轮，连续重标或改评分也照计", () => {
  const a = account([make(10), make(20, "在看"), make(30), make(31, "看过", undefined, { rating: 9 }), make(32)]);
  const before = JSON.stringify(a), data = H.buildHistory(a);
  assert.deepEqual(data.records.map(r => r.round), [1, 2, 3, 4]);
  assert.deepEqual(data.records.map(r => r.key), ["7:42:10", "7:42:30", "7:42:31", "7:42:32"]);
  assert.equal(data.records[2].rating, 9); assert.equal(data.sourceComplete, true);
  assert.equal(JSON.stringify(a), before);
});

test("同一活动重复读取不计两轮；单集、批量进度和其他状态不计完成", () => {
  const a = account([make(10), { ...make(20), cat: 4 }, { ...make(21), cat: 4, detail: { version: 1, action: "更新进度", subjects: [{ id: 42, title: "作品" }], progress: { episodes: 12 } } }, make(30, "想看"), make(40, "抛弃"), make(50, "搁置")]);
  a.events.duplicate = make(10);
  assert.equal(H.buildHistory(a).records.length, 1);
});

test("批量完成为每部作品各增加一轮，各作品分别编号", () => {
  const batch = [{ id: 42, title: "甲", type: 2 }, { id: 43, title: "乙", type: 2 }];
  const data = H.buildHistory(account([make(10, "看过", batch), make(20), make(30, "看过", batch)]));
  assert.deepEqual(data.records.map(r => [r.subjectId, r.round]), [[42, 1], [43, 1], [42, 2], [42, 3], [43, 2]]);
  assert.ok(data.records[0].grouped); assert.equal(data.records[2].grouped, false);
});

test("轮次按完整历史计算，时间相同按 ID 排序；补拉旧记录后稳定 key 保留", () => {
  const one = make(10), two = make(20), three = make(30);
  two.createdAt = 30; three.createdAt = 30;
  const a = account([three, two]);
  const old = H.buildHistory(a).records.at(-1);
  a.events[10] = one;
  const rows = H.buildHistory(a).records;
  assert.deepEqual(rows.map(r => r.eventId), [10, 20, 30]);
  assert.equal(rows.at(-1).key, old.key); assert.equal(rows.at(-1).round, 3);
});

test("资料缺失、仍未补齐、无账号与已移出收藏的历史作品可区分", () => {
  const a = account([make(10), { id: 20, createdAt: 20, cat: 3 }]);
  a.complete = false;
  const data = H.buildHistory(a, []);
  assert.equal(data.records[0].title, "原名"); assert.equal(data.records[0].cover, "");
  assert.equal(data.missingDetails, 1); assert.equal(data.sourceComplete, false);
  assert.deepEqual(H.buildHistory(null).records, []);
  a.complete = true; a.job = { until: 10 }; assert.equal(H.buildHistory(a).sourceComplete, false);
});

test("中文名及封面取本地，历史评分吐槽只用当时快照；支持读过与其他完成语义", () => {
  const a = account([make(10, "读过", [{ id: 42, title: "原书名" }], { rating: 8, note: "当时感受" }), make(20, "听过", [{ id: 50, title: "音乐" }]), make(30, "玩过", [{ id: 51, title: "游戏" }]), make(40, "看过", [{ id: 52, title: "三次元", type: 6 }])]);
  const notes = [{ fm: { bgm_id: 42, title: "中文书名", cover: "https://example.com/cover.jpg", score: 10, bangumi_comment: "现在的感受" } }];
  const before = JSON.stringify(notes), rows = H.buildHistory(a, notes).records;
  assert.deepEqual(rows.map(r => r.mediaType), [1, 3, 4, 6]);
  assert.equal(rows[0].title, "中文书名"); assert.equal(rows[0].recordedTitle, "原书名");
  assert.equal(rows[0].rating, 8); assert.equal(rows[0].note, "当时感受");
  assert.equal(rows[0].cover, notes[0].fm.cover); assert.equal(JSON.stringify(notes), before);
});

test("每轮证据按上次整部完成之后截取；短时间的章节更正留在本轮", () => {
  const watched = { ...make(20), cat: 4, detail: { ...make(20).detail, episode: { id: 100, sort: 1 } } };
  const correction = { ...watched, id: 21, createdAt: 21, detail: { ...watched.detail, action: "想看" } };
  const a = account([make(10), watched, correction, make(30), make(31)]), rows = H.buildHistory(a).records;
  assert.deepEqual(H.roundEvents(a, rows[1]).map(e => e.id), [20, 21, 30]);
  assert.deepEqual(H.roundEvents(a, rows[2]).map(e => e.id), [31]);
  assert.deepEqual(H.roundEvents({ ...a, uid: 9 }, rows[1]), []);
});

test("账号隔离、异常记录过滤、UTC+8 跨年与删除后重算", () => {
  const e = make(10); e.createdAt = Date.parse("2025-12-31T17:00:00Z") / 1000;
  const a = account([e, make(20), { ...make(30), uid: 9 }, { ...make(40), createdAt: Infinity }, { ...make(50), id: -1 }]);
  const data = H.buildHistory(a);
  assert.deepEqual(data.years, [2026, 1970]); assert.equal(data.records.at(-1).date, "2026-01-01");
  delete a.events[20]; assert.equal(H.buildHistory(a).records[0].round, 1);
});

test("正常活动默认采用明确的记录时间，早期补录可保留待核对，推定保留日期与依据", () => {
  const a = account([make(10), make(20), make(30)]), edits = { edits: {
    "7:42:20": { time: null, timeEvidence: "待核对：注册时补录" },
    "7:42:30": { time: { value: "2018-06-12", precision: "day", offset: 8 }, timeEvidence: "推测：用户回忆" }
  } };
  const [normal, pending, estimated] = H.buildHistory(a, [], edits).records;
  assert.deepEqual(normal.watchedTime, normal.time); assert.equal(normal.timeEvidence, "");
  assert.equal(pending.watchedTime, null); assert.equal(pending.time.value, normal.time.value);
  assert.equal(estimated.watchedTime.value, "2018-06-12"); assert.match(estimated.timeEvidence, /推测/);
  assert.equal(a.events[30].createdAt, 30);
});

test("时间轴先归完整月份，超过12条的月份不截断，媒体和多刷记录全部保留", () => {
  const events = Array.from({ length: 15 }, (_, i) => ({ ...make(i + 1), createdAt: Date.parse(`2026-05-${String(i + 1).padStart(2, "0")}T12:00:00Z`) / 1000 }));
  events.push({ ...make(20, "读过", [{ id: 43, title: "书籍", type: 1 }]), createdAt: Date.parse("2026-05-20T12:00:00Z") / 1000 });
  const source = account(events), data = H.buildHistory(source), before = JSON.stringify(data.records), groups = H.timelineGroups(data.records);
  assert.equal(groups.length, 1); assert.equal(groups[0].key, "2026-05"); assert.equal(groups[0].records.length, 16);
  assert.deepEqual(groups[0].records.filter(r => r.subjectId === 42).map(r => r.round), Array.from({ length: 15 }, (_, i) => 15 - i));
  assert.equal(groups[0].records[0].mediaType, 1); assert.equal(JSON.stringify(data.records), before);
});

test("统一时间优先本地修正，正常活动按账号时区归月，年精度和未知月份不伪造", () => {
  const events = [make(10), make(20), make(30), make(40)].map(e => ({ ...e, createdAt: Date.parse("2025-12-31T17:00:00Z") / 1000 }));
  const edits = { edits: {
    "7:42:20": { time: { value: "2024", precision: "year", offset: 8 }, timeEvidence: "推测：只有年份" },
    "7:42:30": { time: { value: "2018-06", precision: "month", offset: 8 }, timeEvidence: "推测：暑假" },
    "7:42:40": { time: null, timeEvidence: "待核对：月份和年份都未知" }
  } };
  const source = account(events), before = JSON.stringify({source, edits}), groups = H.timelineGroups(H.buildHistory(source, [], edits).records);
  assert.deepEqual(groups.map(g => [g.key, g.title]), [["2026-01", "2026 年 1 月"], ["2024", "2024 年 · 月份未记"], ["2018-06", "2018 年 6 月"], ["unknown", "时间未记"]]);
  assert.deepEqual(groups.map(g => g.records[0].displayTime?.precision || null), ["minute", "year", "month", null]);
  assert.deepEqual(groups.map(g => g.records[0].round), [1, 2, 3, 4]);
  assert.equal(JSON.stringify({source, edits}), before);
});

test("跨页以分组为单位保留每条活动，删除与恢复沿用原有轮次投影", () => {
  const events = Array.from({ length: 30 }, (_, i) => ({ ...make(i + 1), createdAt: Date.parse(`2026-${String(Math.floor(i / 10) + 1).padStart(2, "0")}-${String(i % 10 + 1).padStart(2, "0")}T12:00:00Z`) / 1000 }));
  const source = account(events), edits = { edits: { "7:42:15": { deletedAt: "2026-10-25T00:00:00Z" } } };
  const visible = H.timelineGroups(H.buildHistory(source, [], edits).records), pages = [visible.slice(0, 2), visible.slice(2, 4)];
  assert.deepEqual(pages.map(p => p.map(g => [g.key, g.records.length])), [[["2026-03", 10], ["2026-02", 9]], [["2026-01", 10]]]);
  const keys = pages.flat().flatMap(g => g.records.map(r => r.key));
  assert.equal(new Set(keys).size, 29); assert(!keys.includes("7:42:15"));
  edits.edits["7:42:15"].deletedAt = null;
  const restored = H.timelineGroups(H.buildHistory(source, [], edits).records);
  assert.equal(restored[1].records.length, 10); assert.equal(restored[0].records[0].round, 30);
  assert.deepEqual(H.timelineGroups([]), []);
});
