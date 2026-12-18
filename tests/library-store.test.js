"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LibraryStore } = require("../library-store");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ml-store-"));
  t.after(async () => { await fs.rm(root, { recursive: true, force: true }); });
  const store = new LibraryStore(path.join(root, "媒体库数据.json")); await store.load();
  return { root, store };
}

test("集中存储跨实例恢复，串行修改保留其他字段，不重复写入相同内容", async t => {
  const { store, root } = await fixture(t);
  await store.add({ bgm_id: 1, score: 7, custom: { x: 1 } });
  await Promise.all([store.update(1, fm => { fm.score = 8; }), store.update(1, fm => { fm.status = "在看"; })]);
  const read = new LibraryStore(path.join(root, "媒体库数据.json")); await read.load();
  assert.deepEqual(read.get(1).fm, { bgm_id: 1, score: 8, custom: { x: 1 }, status: "在看" });
  const before = await fs.stat(store.file); await store.update(1, () => {});
  assert.equal((await fs.stat(store.file)).mtimeMs, before.mtimeMs);
  const copy = store.get(1); copy.fm.score = 1; assert.equal(store.get(1).fm.score, 8);
});

test("外部修改先阻止覆盖，刷新后读取新值；坏 JSON 不重置为空库", async t => {
  const { store } = await fixture(t); await store.add({ bgm_id: 1, score: 7 });
  const edited = JSON.parse(await fs.readFile(store.file, "utf8")); edited.entries[0].fm.score = 10;
  await fs.writeFile(store.file, JSON.stringify(edited));
  await assert.rejects(store.update(1, fm => { fm.score = 1; }), /外部修改/);
  await store.refresh(); assert.equal(store.get(1).fm.score, 10);
  await fs.writeFile(store.file, "broken");
  await assert.rejects(store.refresh(), /无法解析/); assert.equal(store.get(1).fm.score, 10);
  assert.equal(await fs.readFile(store.file, "utf8"), "broken");
});

test("写入失败不推进内存数据，后续操作可恢复，拒绝重复 ID 和路径穿越", async t => {
  const { store } = await fixture(t); await store.add({ bgm_id: 1, score: 7 });
  const write = store.io.write.bind(store.io); store.io.write = async () => { throw new Error("disk full"); };
  await assert.rejects(store.update(1, fm => { fm.score = 10; }), /disk full/);
  assert.equal(store.get(1).fm.score, 7); store.io.write = write;
  await store.update(1, fm => { fm.score = 9; }); assert.equal(store.get(1).fm.score, 9);
  await assert.rejects(store.add({ bgm_id: 1 }), /已存在/);
  await assert.rejects(store.update(1, (fm, entry) => { entry.notePath = "../outside.md"; }), /路径/);
});
