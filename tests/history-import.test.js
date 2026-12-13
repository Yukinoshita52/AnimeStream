"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildPlan, applyPlan, undo } = require("../scripts/import-memo-history");
const { HistoryStore } = require("../history-store");
const H = require("../completion-history");
const batch = { id: 10, cat: 3, createdAt: 1700000000, detail: { version: 1, action: "看过", subjects: [{ id: 42, title: "甲", type: 2 }, { id: 43, title: "乙", type: 2 }] } };
const account = { uid: 7, offset: 8, events: { 10: batch } };
const manifest = { uid: 7, pendingEventIDs: [10], items: [{ subjectId: 42, eventId: 10, time: "2018-06-12", timeEvidence: "推测：用户回忆", source: "截图 1" }] };
async function memory() { let raw = null; const store = new HistoryStore("memory", { io: { read: async () => raw, write: async text => { raw = text; } } }); await store.load(); return store; }

test("导入使用现有作品关联，备份先于原子修改，未知旧番保留待核对，完成次数不变", async () => {
  const store = await memory(), source = JSON.stringify(account), plan = buildPlan(account, [], store.read(), manifest);
  assert.equal(plan.changes.length, 2);
  await assert.rejects(applyPlan(store, plan, async () => { throw Error("backup failed"); }), /backup failed/);
  assert.deepEqual(store.read().edits, {});
  const receipt = await applyPlan(store, plan, async () => { assert.deepEqual(store.read().edits, {}); });
  const rows = H.buildHistory(account, [], store.read()).records;
  assert.equal(rows.length, 2); assert.equal(rows.find(r => r.subjectId === 42).watchedTime.value, "2018-06-12"); assert.equal(rows.find(r => r.subjectId === 43).watchedTime, null);
  assert.equal(JSON.stringify(account), source);
  assert.equal(buildPlan(account, [], store.read(), manifest).changes.length, 0, "重复导入必须保留现有修正");
  await undo(store, receipt);
  assert.equal(store.get("7:42:10").time, null); assert.equal(store.get("7:42:10").timeEvidence, "");
});

test("错账号、缺失完成活动、重复目标停止；已有手动修正不覆盖，后续编辑阻止批量撤销", async () => {
  const store = await memory();
  assert.throws(() => buildPlan(account, [], store.read(), { ...manifest, uid: 8 }));
  assert.throws(() => buildPlan(account, [], store.read(), { ...manifest, items: [{ ...manifest.items[0], eventId: 99 }] }));
  assert.throws(() => buildPlan(account, [], store.read(), { ...manifest, items: [...manifest.items, ...manifest.items] }));
  assert.throws(() => buildPlan(account, [], store.read(), { ...manifest, items: [{ ...manifest.items[0], range: ['2019-01-01', '2019-12-31'] }] }), /超出依据范围/);
  await store.change(7, 43, batch, { deleted: true });
  const plan = buildPlan(account, [], store.read(), manifest);
  assert.equal(plan.changes.length, 1);
  const receipt = await applyPlan(store, plan, async () => {});
  await store.change(7, 42, batch, { timeEvidence: "手动修改" }, 1);
  await assert.rejects(undo(store, receipt), /已有新的编辑/);
  assert.equal(store.get("7:42:10").timeEvidence, "手动修改"); assert(store.get("7:43:10").deletedAt);
});
