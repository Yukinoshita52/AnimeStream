"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { HistoryStore } = require("../history-store");
const H = require("../completion-history");
const Time = require("../history-time");
const event = (id = 10, subjects = [{ id: 42, title: "甲", type: 2 }]) => ({ id, createdAt: 1700000000 + id, cat: 3,
  detail: { version: 1, action: "看过", subjects } });
const account = events => ({ uid: 7, offset: 8, complete: true, detailsVersion: 1, events: Object.fromEntries(events.map(e => [e.id, e])) });
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ml-history-")), file = path.join(dir, "history-edits.json");
  t.after(async () => { await fs.rm(dir, { recursive: true, force: true }); });
  const store = new HistoryStore(file); assert.equal(await store.load(), false);
  return { store, file };
}

test("首次读取不创建数据；删除经重新同步、完整换缓存及插件重载后仍生效", async t => {
  const { store, file } = await fixture(t), source = account([event(), event(20)]), before = JSON.stringify(source);
  await assert.rejects(fs.access(file), { code: "ENOENT" });
  const receipt = await store.change(7, 42, event(), { deleted: true });
  assert.equal(receipt.before, null);
  const reload = new HistoryStore(file, { required: true }); await reload.load();
  for (const a of [source, JSON.parse(JSON.stringify(source)), account([{ ...event(), detail: { ...event().detail, rating: 9 } }, event(20)])]) {
    const rows = H.activityRows(a, reload.read(), 42);
    assert.equal(rows.find(r => r.id === 10).deleted, true);
    assert.deepEqual(H.buildHistory(a, [], reload.read()).records.map(r => [r.eventId, r.round]), [[20, 1]]);
  }
  assert.equal(JSON.stringify(source), before, "任何本地修正不得回写原始缓存");
});

test("缓存清空仍可定位已删除项并恢复，仅本地快照不假称远端存在", async t => {
  const { store } = await fixture(t);
  await store.change(7, 42, event(), { deleted: true });
  const empty = account([]), row = H.activityRows(empty, store.read(), 42)[0];
  assert.equal(row.sourceMissing, true); assert.equal(row.deleted, true);
  await store.change(7, 42, row, { deleted: false }, row.revision);
  assert.equal(H.buildHistory(empty, [], store.read()).records.length, 1);
  assert.equal(H.buildHistory(empty, [], store.read()).records[0].sourceMissing, true);
  assert.equal(Object.keys(empty.events).length, 0);
});

test("批量胶囊按作品隔离，账号使用数值 ID 隔离", async t => {
  const { store } = await fixture(t), batch = event(10, [{ id: 42, title: "甲" }, { id: 43, title: "乙" }]), a = account([batch]);
  await store.change(7, 42, batch, { deleted: true });
  assert.deepEqual(H.buildHistory(a, [], store.read()).records.map(r => r.subjectId), [43]);
  assert.equal(store.read().edits["7:42:10"].snapshot.detail.subjects.length, 1);
  assert.equal(store.read().edits["7:42:10"].snapshot.detail.subjectCount, 2);
  assert.equal(H.buildHistory({ ...a, uid: 9 }, [], store.read()).records.length, 2);
  await assert.rejects(store.change(7, 42, { ...batch, uid: 9 }, { deleted: true }), /不属于/);
});

test("所有活动均可改时间；删除恢复保留修改，不改来源时间与活动 ID", async t => {
  const { store } = await fixture(t), single = { ...event(), cat: 4, detail: { ...event().detail, episode: { id: 100, sort: 12 } } }, a = account([single]);
  const corrected = await store.change(7, 42, single, { time: Time.parseTime("2019-06", 8) });
  let row = H.activityRows(a, store.read(), 42)[0];
  assert.equal(row.time.value, "2019-06"); assert.equal(row.time.precision, "month"); assert.equal(row.recordedAt, single.createdAt);
  const removed = await store.change(7, 42, single, { deleted: true }, corrected.after.revision);
  assert.equal(removed.before.deletedAt, null, "receipt 的 before 不能被后续修改污染");
  await store.change(7, 42, single, { deleted: false }, removed.after.revision);
  row = H.activityRows(a, store.read(), 42)[0]; assert.equal(row.corrected, true); assert.equal(row.time.value, "2019-06");
  assert.equal(H.buildHistory(a, [], store.read()).records.length, 0, "章节活动不增加整部完成数");
  await store.change(7, 42, single, { time: null }, row.revision);
  assert.equal(H.activityRows(a, store.read(), 42)[0].corrected, false);
});

test("本地时间重排但不改变原始轮次证据，精度不补造日/月", async t => {
  const { store } = await fixture(t), a = account([event(10), event(20)]);
  await store.change(7, 42, event(20), { time: Time.parseTime("2001", 8) });
  assert.deepEqual(H.activityRows(a, store.read()).map(r => r.id), [10, 20]);
  const row = H.buildHistory(a, [], store.read()).records[1];
  assert.equal(row.time.value, "2001"); assert.equal(row.time.precision, "year");
  assert.equal(row.round, 2); assert.deepEqual(H.roundEvents(a, row, store.read()).map(r => r.id), [20]);
});

test("日期严检闰年、日月和时刻，支持年/月/日/分钟，固定账号时区", () => {
  for (const v of ["2023-02-29", "2024-02-30", "2025-13", "2026-00", "0000", "2026-01-01T24:00", "2026-01-01T12:60", "2026/01", "2026-1-1"]) assert.equal(Time.parseTime(v), null, v);
  for (const [v, p] of [["2024", "year"], ["2024-02", "month"], ["2024-02-29", "day"], ["2024-02-29T23:59", "minute"]]) {
    assert.deepEqual(Time.parseTime(v, 8), { value: v, precision: p, offset: 8 });
  }
});

test("时间依据与日期一起保存，旧数据兼容空依据，删除恢复及重载不会丢失", async t => {
  const { store, file } = await fixture(t), a = account([event()]);
  await store.change(7, 42, event(), { time: Time.parseTime("2018-06-12"), timeEvidence: "推测：约在 2018 年 6 月完成 <script>纯文本</script>" });
  await store.change(7, 42, event(), { deleted: true }, 1);
  await store.change(7, 42, event(), { deleted: false }, 2);
  const loaded = new HistoryStore(file); await loaded.load();
  assert.match(H.activityRows(a, loaded.read())[0].timeEvidence, /推测/);
  assert.match(H.buildHistory(a, [], loaded.read()).records[0].timeEvidence, /推测/);
  const raw = loaded.read(); delete raw.edits["7:42:10"].timeEvidence;
  await fs.writeFile(file, JSON.stringify(raw)); await loaded.refresh();
  assert.equal(H.activityRows(a, loaded.read())[0].timeEvidence, "");
  assert.equal(loaded.read().edits["7:42:10"].timeEvidence, undefined, "读取旧数据不隐式重写");
  await loaded.change(7, 42, event(), { timeEvidence: "新的依据" }, 3);
  await loaded.change(7, 42, event(), { time: null }, 4);
  assert.equal(loaded.get("7:42:10").timeEvidence, "");
});

test("批量时间修正整批校验并只落盘一次，冲突、非法依据或磁盘失败不产生部分导入", async () => {
  let raw = null, writes = 0, failed = false;
  const store = new HistoryStore("memory", { io: { read: async () => raw, write: async text => { if (failed) throw Error("disk full"); raw = text; writes++; } } }); await store.load();
  const updates = [10, 20].map(id => ({ subjectId: 42, event: event(id), change: { time: Time.parseTime("2001"), timeEvidence: "估计" } }));
  await assert.rejects(store.changeMany(7, [updates[0], { ...updates[1], expectedRevision: 1 }]), /刚刚被修改/);
  await assert.rejects(store.changeMany(7, [updates[0], { ...updates[1], change: { timeEvidence: 123 } }]), /时间依据/);
  await assert.rejects(store.changeMany(7, [updates[0], updates[0]]), /重复/);
  assert.equal(raw, null); assert.equal(writes, 0); assert.deepEqual(store.read().edits, {});
  failed = true; await assert.rejects(store.changeMany(7, updates), /disk full/); failed = false;
  assert.deepEqual(store.read().edits, {});
  const receipts = await store.changeMany(7, updates); assert.equal(writes, 1); assert.equal(receipts.length, 2);
  assert.equal(receipts[0].before, null); assert.equal(receipts[0].after.timeEvidence, "估计");
  for (const value of [null, 123, "a".repeat(2001), "bad\u0000value"]) await assert.rejects(store.change(7, 42, event(), { timeEvidence: value }, 1), /时间依据/);
  assert.equal(writes, 1);
});

test("串行修改及乐观版本校验防止旧页面/旧撤销覆盖新编辑", async t => {
  const { store } = await fixture(t);
  const outcomes = await Promise.allSettled([store.change(7, 42, event(), { deleted: true }), store.change(7, 42, event(), { time: Time.parseTime("2020") })]);
  assert.equal(outcomes[0].status, "fulfilled"); assert.equal(outcomes[1].status, "rejected");
  assert.match(outcomes[1].reason.message, /刚刚被修改/);
  await store.change(7, 42, event(), { time: Time.parseTime("2020") }, 1);
  await assert.rejects(store.change(7, 42, event(), { deleted: false }, 1), /刚刚被修改/);
  assert.equal(store.get("7:42:10").deletedAt !== null, true); assert.equal(store.get("7:42:10").time.value, "2020");
});

test("磁盘写失败不更新内存；外部变化、损坏和文件丢失均停止覆盖", async t => {
  const { store, file } = await fixture(t), write = store.io.write.bind(store.io);
  store.io.write = async () => { throw new Error("disk full"); };
  await assert.rejects(store.change(7, 42, event(), { deleted: true }), /disk full/);
  assert.deepEqual(store.read().edits, {}); store.io.write = write;
  await store.change(7, 42, event(), { deleted: true });
  const raw = await fs.readFile(file, "utf8"); await fs.writeFile(file, raw + " ");
  await assert.rejects(store.change(7, 42, event(), { deleted: false }, 1), /外部修改/);
  await store.refresh(); await fs.writeFile(file, "broken");
  await assert.rejects(store.refresh(), /无法解析/); assert.equal(store.get("7:42:10").revision, 1);
  await fs.unlink(file); await assert.rejects(store.refresh(), /已移走/);
  const restarted = new HistoryStore(file, { required: true }); await assert.rejects(restarted.load(), /文件缺失/);
  await fs.writeFile(file, "broken");
  const initiallyBroken = new HistoryStore(file); await assert.rejects(initiallyBroken.load(), /无法解析/);
  await fs.unlink(file); await assert.rejects(initiallyBroken.load(), /文件缺失/, "已见过坏文件也不能删除后静默重建空修正集");
});
