"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LibraryStore } = require("../library-store");
const migration = require("../library-migration");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ml-store-")), files = new Map();
  t.after(async () => { await fs.rm(root, { recursive: true, force: true }); });
  const store = new LibraryStore(path.join(root, "媒体库数据.json")); await store.load();
  const plugin = { library: store, manifest: { dir: ".obsidian/plugins/media-library" }, app: { vault: {
    adapter: { getBasePath: () => root }, getAbstractFileByPath: name => files.get(name),
    createFolder: async name => { await fs.mkdir(path.join(root, name), { recursive: true }); files.set(name, { path: name }); },
    create: async (name, text) => { await fs.writeFile(path.join(root, name), text, { flag: "wx" }); const file = { path: name }; files.set(name, file); return file; },
    read: async file => fs.readFile(path.join(root, file.path), "utf8")
  } } };
  async function legacy(id, body = "\n# 测试\n\n[打开 Bangumi](https://bgm.tv/subject/1) · [[媒体库]]\n\n## 感想\n\n## 片段与摘记\n", folder = "Anime") {
    const fm = { bgm_id: id, media_type: folder === "Books" ? "book" : "anime", bgm_user: "alice", title: "测试 " + id,
      status: "在看", score: 9, rss_enabled: true, rss_feeds: ["https://example.test/feed"], watched_episode_ids: [11], custom: { keep: [1, 2] } };
    const item = { path: `${folder}/测试 [${id}].md`, fm, body, raw: `---\n${JSON.stringify(fm)}\n---\n${body}` };
    await fs.mkdir(path.join(root, folder), { recursive: true }); await fs.writeFile(path.join(root, item.path), item.raw);
    return item;
  }
  return { root, store, plugin, legacy };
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

test("完整备份后迁移所有属性，保留额外正文；纯模板不生成感想文件", async t => {
  const { root, plugin, store, legacy } = await fixture(t);
  const a = await legacy(1, "\n# 我的作品\n\n[本地播放](../Media/Anime/test.mp4)\n\n我的感想\n"), b = await legacy(2, undefined, "Books");
  await fs.mkdir(path.join(root, plugin.manifest.dir), { recursive: true });
  const config = '{"baselines":{"alice:1":{"score":9}},"settings":{"bangumiSecret":"key-name"}}';
  await fs.writeFile(path.join(root, plugin.manifest.dir, "data.json"), config);
  await fs.writeFile(path.join(root, "全媒体库.base"), "views: []");
  await fs.mkdir(path.join(root, "AnimeList")); await fs.writeFile(path.join(root, "AnimeList", "keep.md"), "keep");
  await migration.migrate(plugin, [a, b]);
  assert.deepEqual(store.list().map(x => x.fm), [a.fm, b.fm]);
  assert.equal(store.get(2).notePath, null);
  assert.equal(store.get(1).notePath, null);
  assert.deepEqual(store.get(1).legacyNote, { source: a.path, markdown: a.body });
  await assert.rejects(fs.access(path.join(root, "感想")), { code: "ENOENT" });
  const backup = path.join(root, store.data.migration.backup);
  assert.equal(await fs.readFile(path.join(backup, a.path), "utf8"), a.raw);
  assert.equal(await fs.readFile(path.join(backup, b.path), "utf8"), b.raw);
  assert.equal(await fs.readFile(path.join(backup, "plugin-data.json"), "utf8"), config);
  assert.equal(await fs.readFile(path.join(root, plugin.manifest.dir, "data.json"), "utf8"), config);
  await assert.rejects(fs.access(path.join(root, "Anime")), { code: "ENOENT" });
  await assert.rejects(fs.access(path.join(root, "Books")), { code: "ENOENT" });
  await assert.rejects(fs.access(path.join(root, "全媒体库.base")), { code: "ENOENT" });
  assert.equal(await fs.readFile(path.join(root, "AnimeList", "keep.md"), "utf8"), "keep");
  assert.equal(store.data.migration.complete, true);
});

test("集中数据保存失败保留原笔记和备份，不提前删除", async t => {
  const { root, plugin, store, legacy } = await fixture(t), item = await legacy(1);
  store.io.write = async () => { throw new Error("disk full"); };
  await assert.rejects(migration.migrate(plugin, [item]), /disk full/);
  assert.equal(await fs.readFile(path.join(root, item.path), "utf8"), item.raw);
  const backups = await fs.readdir(path.join(root, plugin.manifest.dir, "backups"));
  assert.equal(backups.length, 1);
  assert.equal(await fs.readFile(path.join(root, plugin.manifest.dir, "backups", backups[0], item.path), "utf8"), item.raw);
});

test("迁移期间旧笔记变化停止全部清理，可重载继续已中断迁移", async t => {
  const { root, plugin, store, legacy } = await fixture(t), a = await legacy(1), b = await legacy(2, undefined, "Books");
  const write = store.io.write.bind(store.io); let once = false;
  store.io.write = async (...args) => { await write(...args); if (!once) { once = true; await fs.writeFile(path.join(root, b.path), b.raw + "新编辑"); } };
  await assert.rejects(migration.migrate(plugin, [a, b]), /新修改/);
  assert.equal(await fs.readFile(path.join(root, a.path), "utf8"), a.raw);
  assert.equal(store.data.migration.complete, false);
  await fs.writeFile(path.join(root, b.path), b.raw);
  await fs.unlink(path.join(root, a.path)); // a prior cleanup may already have finished before a crash
  plugin.library = new LibraryStore(store.file); await plugin.library.load(); await migration.finish(plugin);
  assert.equal(plugin.library.data.migration.complete, true);
  await assert.rejects(fs.access(path.join(root, b.path)), { code: "ENOENT" });
});

test("备份损坏时拒绝清理剩余原件，未识别的目录文件保留", async t => {
  const { root, plugin, store, legacy } = await fixture(t), item = await legacy(1);
  await fs.writeFile(path.join(root, "Anime", "keep.txt"), "keep");
  await migration.migrate(plugin, [item]);
  assert.equal(await fs.readFile(path.join(root, "Anime", "keep.txt"), "utf8"), "keep");
  await fs.writeFile(path.join(root, item.path), item.raw);
  await store.mutate(data => { data.migration.complete = false; });
  await fs.writeFile(path.join(root, store.data.migration.backup, item.path), "broken");
  await assert.rejects(migration.finish(plugin), /备份已变化/);
  assert.equal(await fs.readFile(path.join(root, item.path), "utf8"), item.raw);
});

test("链接目录不导出或删除库外文件", async t => {
  const { root, plugin, legacy } = await fixture(t), item = await legacy(1);
  const other = path.join(root, "outside"); await fs.rename(path.join(root, "Anime"), other);
  await fs.symlink(other, path.join(root, "Anime"), "junction");
  await assert.rejects(migration.migrate(plugin, [item]), /链接/);
  assert.equal(await fs.readFile(path.join(other, path.basename(item.path)), "utf8"), item.raw);
});
