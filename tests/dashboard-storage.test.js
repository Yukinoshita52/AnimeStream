"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { relocate, retire, resourceOnly } = require("../dashboard-storage");
const { LibraryStore } = require("../library-store");
const PLUGIN = ".obsidian/plugins/media-library";
const BASE = "views:\n  - type: table\n    name: 视图\n";
const RESOURCE = "---\nbgm_id: 1\nmedia_library_note: true\n---\n\n# 作品\n\n[打开 Bangumi](https://bgm.tv/subject/1) · [[媒体库]]\n\n## 观后感\n\n## 片段与摘记\n\n## 本地资源\n\n- [播放](file:///media/test.mp4)\n- 文件大小：1 MiB\n";

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ml-dashboard-"));
  t.after(async () => { await fs.rm(root, { recursive: true, force: true }); });
  const write = async (name, text) => { await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true }); await fs.writeFile(path.join(root, name), text); };
  await write(PLUGIN + "/keep.txt", "plugin");
  return { root, write, read: name => fs.readFile(path.join(root, name), "utf8") };
}
async function library(root, entries = [{ fm: { bgm_id: 1, status: "在看", score: 8, custom: { keep: true } }, notePath: "感想/作品 [1].md" }]) {
  await fs.mkdir(path.join(root, "AnimeStream"), { recursive: true });
  const store = new LibraryStore(path.join(root, "AnimeStream", "library.json")); await store.load(); await store.replace(entries);
  return { library: store, manifest: { dir: PLUGIN }, app: { vault: { adapter: { getBasePath: () => root } } } };
}

test("数据搬入自有目录前备份，保留全部数据，复用封面且不碰 AnimeList", async t => {
  const f = await fixture(t), original = JSON.stringify({ version: 1, entries: [{ fm: { bgm_id: 1, score: 7 }, notePath: null }], migration: { complete: true } });
  await f.write("媒体库数据.json", original); await f.write(PLUGIN + "/cache/covers/test.jpg", "image");
  await f.write("AnimeList/keep.md", "user plugin");
  await relocate(f.root, PLUGIN);
  assert.equal(await f.read("AnimeStream/library.json"), original);
  assert.equal(await f.read("AnimeStream/Covers/test.jpg"), "image");
  assert.equal(await f.read("AnimeList/keep.md"), "user plugin");
  await assert.rejects(f.read("媒体库数据.json"), { code: "ENOENT" });
  const backups = await fs.readdir(path.join(f.root, PLUGIN, "backups"));
  assert.equal(await f.read(PLUGIN + "/backups/" + backups[0] + "/媒体库数据.json"), original);
  await relocate(f.root, PLUGIN); assert.equal(await f.read("AnimeStream/library.json"), original);
});

test("两份不同数据不合并覆盖，相同副本允许继续中断搬迁", async t => {
  const f = await fixture(t), a = JSON.stringify({ version: 1, entries: [{ fm: { bgm_id: 1, score: 7 } }] }), b = a.replace('"score":7', '"score":9');
  await f.write("媒体库数据.json", a); await f.write("AnimeStream/library.json", b);
  await assert.rejects(relocate(f.root, PLUGIN), /两份不同/);
  assert.equal(await f.read("媒体库数据.json"), a); assert.equal(await f.read("AnimeStream/library.json"), b);
  await f.write("AnimeStream/library.json", a); await relocate(f.root, PLUGIN);
  await assert.rejects(f.read("媒体库数据.json"), { code: "ENOENT" });
});

test("旧资源只作为记录保存，清理已备份入口，不改收藏字段或真正感想", async t => {
  const f = await fixture(t), p = await library(f.root), before = p.library.get(1).fm;
  await f.write("感想/作品 [1].md", RESOURCE); await f.write("感想/用户感想.md", "我的感想，保留");
  await f.write("媒体库.md", "```media-library\n```"); await f.write("使用指南.md", "old guide"); await f.write("未命名.base", BASE);
  await retire(p);
  const entry = p.library.get(1), backup = p.library.data.dashboardLayout.backup;
  assert.deepEqual(entry.fm, before); assert.equal(entry.notePath, null);
  assert.deepEqual(entry.legacyResources, { source: "感想/作品 [1].md", markdown: RESOURCE });
  assert.equal(await f.read(backup + "/感想/作品 [1].md"), RESOURCE);
  assert.equal(await f.read("感想/用户感想.md"), "我的感想，保留");
  for (const name of ["感想/作品 [1].md", "媒体库.md", "使用指南.md", "未命名.base"]) await assert.rejects(f.read(name), { code: "ENOENT" });
  assert.equal(p.library.data.dashboardLayout.complete, true);
  const raw = p.library.raw; await retire(p); assert.equal(p.library.raw, raw);
});

test("非默认 Base 和有真实文字的感想不删除，也不误判为资源", async t => {
  const f = await fixture(t), p = await library(f.root), text = RESOURCE.replace("## 观后感", "## 观后感\n这集演出很好");
  await f.write("感想/作品 [1].md", text); await f.write("未命名.base", BASE + "filters: score > 7\n");
  await retire(p);
  assert.equal(await f.read("感想/作品 [1].md"), text); assert.ok(await f.read("未命名.base"));
  assert.equal(p.library.get(1).notePath, "感想/作品 [1].md");
  assert.equal(resourceOnly(text), false); assert.equal(resourceOnly(RESOURCE), true);
});

test("保存失败不清理入口或原始资源", async t => {
  const f = await fixture(t), p = await library(f.root);
  await f.write("媒体库.md", "old home"); await f.write("感想/作品 [1].md", RESOURCE);
  p.library.io.write = async () => { throw new Error("disk full"); };
  await assert.rejects(retire(p), /disk full/);
  assert.equal(await f.read("媒体库.md"), "old home"); assert.equal(await f.read("感想/作品 [1].md"), RESOURCE);
  assert.equal(p.library.get(1).notePath, "感想/作品 [1].md");
});

test("原文件新编辑时停止所有删除，下次可继续未完成清理", async t => {
  const f = await fixture(t), p = await library(f.root);
  await f.write("媒体库.md", "home"); await f.write("使用指南.md", "guide"); await f.write("感想/作品 [1].md", RESOURCE);
  const write = p.library.io.write.bind(p.library.io); let once = false;
  p.library.io.write = async (...args) => { await write(...args); if (!once) { once = true; await f.write("使用指南.md", "new edit"); } };
  await assert.rejects(retire(p), /新编辑/);
  assert.equal(await f.read("媒体库.md"), "home"); assert.equal(await f.read("感想/作品 [1].md"), RESOURCE);
  assert.equal(p.library.data.dashboardLayout.complete, false);
  await f.write("使用指南.md", "guide"); await retire(p);
  await assert.rejects(f.read("媒体库.md"), { code: "ENOENT" });
  assert.equal(p.library.data.dashboardLayout.complete, true);
});

test("数据目录为链接时停止，不写入或移走外部内容", async t => {
  const f = await fixture(t); await f.write("outside/keep.txt", "keep");
  await fs.symlink(path.join(f.root, "outside"), path.join(f.root, "AnimeStream"), "junction");
  const original = '{"version":1,"entries":[]}'; await f.write("媒体库数据.json", original);
  await assert.rejects(relocate(f.root, PLUGIN), /不是普通/);
  assert.equal(await f.read("outside/keep.txt"), "keep"); assert.equal(await f.read("媒体库数据.json"), original);
});

test("旧资源笔记已手动删除时，仍可完成看板布局初始化", async t => {
  const f = await fixture(t), p = await library(f.root), before = p.library.get(1).fm;
  await retire(p);
  assert.equal(p.library.data.dashboardLayout.complete, true);
  assert.deepEqual(p.library.get(1).fm, before);
});
