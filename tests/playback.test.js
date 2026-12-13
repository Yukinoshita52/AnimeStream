"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os");
const P = require("../playback");

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ml-playback-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const opened = [], settings = { downloadRoot: path.dirname(root), resourceFolder: root };
  let writes = 0, raw = null;
  const io = { read: async () => raw, write: async text => { raw = text; writes++; } };
  const rows = [1, 2, 3].map(n => ({ type: n === 1 ? 2 : 0, episode: { id: 100 + n, type: 0, sort: n + 13, ep: n } }));
  const plugin = { settings, clientForWrite: async () => ({ episodes: async () => rows }) };
  const playback = new P.Playback(plugin, "unused", { io, openPath: async target => { opened.push(target); return ""; } });
  return { root, opened, rows, playback, settings, writes: () => writes, raw: () => raw };
}
const file = (number, extra = {}) => ({ number, revision: 1, mtimeMs: 1, path: `/x/${number}.mkv`, ...extra });
const write = async (target, content = "video") => { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content); };

test("按整部作品判定编号方式，同集取最高版本再取最新", () => {
  const rows = [{ type: 0, episode: { id: 1, type: 0, sort: 14, ep: 1 } }, { type: 0, episode: { id: 2, type: 0, sort: 15, ep: 2 } }, { type: 0, episode: { id: 9, type: 1, sort: 1 } }];
  const v1 = file(14, { path: "/a" }), v2 = file(14, { path: "/b", revision: 2 }), byEp = file(15), stray = file(null), far = file(99);
  const result = P.matchEpisodes([v1, v2, byEp, stray, far], rows);
  assert.equal(result.files.get(1), v2);
  assert.equal(result.files.get(2), byEp);
  assert.equal(result.files.has(9), false);
  assert.equal(result.unmatched, 2);
});

test("季内编号与连续序号区间重叠时不错配，同一文件不匹配两集", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ type: 0, episode: { id: i + 1, type: 0, sort: i + 12, ep: i + 1 } }));
  const files = Array.from({ length: 12 }, (_, i) => file(i + 1));
  const { files: map } = P.matchEpisodes(files, rows);
  assert.equal(map.get(1).number, 1);
  assert.equal(map.get(12).number, 12);
  assert.equal(new Set(map.values()).size, 12);
});

test("目录混有多季时整体不匹配，包括只有一季才有的集数", () => {
  const rows = [5, 7].map(n => ({ type: 0, episode: { id: n, type: 0, sort: n, ep: n } }));
  const result = P.matchEpisodes([file(5, { season: 1 }), file(5, { season: 2 }), file(7, { season: 1 })], rows);
  assert.equal(result.files.size, 0);
  assert.equal(result.unmatched, 3);
});

test("季号也从文件名和子目录识别", async t => {
  const f = await fixture(t);
  await write(path.join(f.root, "作品", "Season 1", "T - 02.mkv"));
  await write(path.join(f.root, "作品", "Season 2", "T - 02.mkv"));
  await write(path.join(f.root, "作品", "作品 第2季 - 03.mkv"));
  const files = await P.scanFolder(path.join(f.root, "作品"));
  assert.deepEqual(files.map(x => x.season).sort(), [1, 2, 2]);
});

test("序号和季内集数命中相同且两者不同时不猜；两者相同时正常匹配", () => {
  const rows = Array.from({ length: 24 }, (_, i) => ({ type: 0, episode: { id: i + 1, type: 0, sort: i + 13, ep: i + 1 } }));
  assert.equal(P.matchEpisodes([file(13), file(14)], rows).files.size, 0);
  const same = [{ type: 0, episode: { id: 1, type: 0, sort: 1, ep: 1 } }];
  assert.equal(P.matchEpisodes([file(1)], same).files.size, 1);
});

test("进行中的章节请求不把旧数据写回失效后的缓存", async t => {
  const f = await fixture(t);
  let release, calls = 0;
  f.playback.plugin.clientForWrite = async () => ({ episodes: async () => { calls++; if (calls === 1) await new Promise(r => { release = r; }); return f.rows; } });
  const first = f.playback.episodes(7, "a");
  await new Promise(r => setTimeout(r, 5));
  f.playback.invalidate(7);
  release(); await first;
  await f.playback.episodes(7, "a");
  assert.equal(calls, 2);
});

test("文件名集数：特典排除，季号、分辨率和第 0 集不误判", async t => {
  const f = await fixture(t);
  const names = ["作品 第2季 - 05 [720p].mkv", "作品 [720][06].mkv", "作品 第07話.mkv", "Work.S02E08.mkv", "作品 - 00 [720p].mkv", "[A][T][12END][1080p].mkv", "作品 - 01 [ncop].mkv", "[OVA][02].mkv", "T - Special - 01.mkv", "作品OVA - 02.mkv"];
  for (const name of names) await write(path.join(f.root, "作品", name));
  const files = await P.scanFolder(path.join(f.root, "作品"));
  assert.deepEqual(files.map(x => x.number).sort((a, b) => a - b), [0, 5, 6, 7, 8, 12]);
});

test("下一集与 +1 规则一致：最后已看之后，不回填空缺", () => {
  const rows = [1, 2, 3, 4].map(n => ({ type: n === 3 ? 2 : 0, episode: { id: n, type: 0, sort: n } }));
  assert.equal(P.nextEpisode(rows).episode.id, 4);
});

test("散放文件按作品名分组，分集和版本号不影响分组", () => {
  assert.equal(P.seriesName("[ANi] 作品 - 14 [1080P][Baha].mp4"), "[ANi] 作品");
  assert.equal(P.seriesName("[ANi] 作品 - 15v2 [1080P].mkv"), "[ANi] 作品");
  assert.equal(P.seriesName("Work.S01E05.mkv"), "Work.");
  assert.equal(P.seriesName("作品 第07話.mkv"), P.seriesName("作品 第08話.mkv"));
});

test("候选列出子目录和散放文件，跳过特典、隐藏、未完成和符号链接", async t => {
  const f = await fixture(t);
  await write(path.join(f.root, "[ANi] 作品", "[ANi] 作品 - 14 [1080P].mp4"));
  await write(path.join(f.root, "[ANi] 作品", "SPs", "[ANi] 作品 - 01 [NCOP].mp4"));
  await write(path.join(f.root, "[ANi] 作品", "[ANi] 作品 - 15 [1080P].mp4.!qB"));
  await write(path.join(f.root, ".incomplete", "x - 01.mp4"));
  await write(path.join(f.root, "只有字幕", "a.ass"));
  await write(path.join(f.root, "[Sub] 散放 - 01 [720p].mkv"));
  await write(path.join(f.root, "[Sub] 散放 - 02 [720p].mkv"));
  await fs.symlink(path.join(f.root, "[ANi] 作品"), path.join(f.root, "链接"));
  const items = await P.listCandidates(f.root);
  assert.deepEqual(items.map(i => [i.label, i.count]).sort(), [["[ANi] 作品", 1], ["[Sub] 散放", 2]]);
  assert.deepEqual(await P.listCandidates(path.join(f.root, "不存在")), []);
});

test("无权限的子目录只跳过，不影响其他候选", { skip: process.getuid?.() === 0 }, async t => {
  const f = await fixture(t), blocked = path.join(f.root, "无权限");
  await write(path.join(f.root, "作品", "作品 - 01 [720p].mkv"));
  await fs.mkdir(blocked); await fs.chmod(blocked, 0);
  try { assert.deepEqual((await P.listCandidates(f.root)).map(i => i.label), ["作品"]); }
  finally { await fs.chmod(blocked, 0o700); }
});

test("候选按作品名相似度排序", () => {
  const ranked = P.rankCandidates([{ label: "葬送的芙莉莲" }, { label: "[ANi] 弹珠汽水瓶里的千岁同学 第2部分" }], ["弹珠汽水瓶里的千岁同学 第2部分", "千歳くんはラムネ瓶のなか"]);
  assert.equal(ranked[0].score, 1);
  assert.match(ranked[0].label, /弹珠/);
  assert.equal(ranked[1].score, 0);
});

test("没有绑定或没有对应文件时保持 +1", async t => {
  const f = await fixture(t), fm = { bgm_id: 7, collection_updated_at: "a" };
  assert.equal(await f.playback.cardState(fm), null);
  await write(path.join(f.root, "作品", "作品 - 99 [720p].mkv"));
  await f.playback.bind(7, { folder: "作品", series: "" });
  assert.equal(await f.playback.cardState(fm), null);
});

test("播放只记录播放章节，再次点看过后才前进；不写 Bangumi", async t => {
  const f = await fixture(t), fm = { bgm_id: 7, collection_updated_at: "a" };
  await write(path.join(f.root, "作品", "作品 - 15 [720p].mkv"));
  await f.playback.bind(7, { folder: "作品", series: "" });
  const state = await f.playback.cardState(fm);
  assert.deepEqual(state, { mode: "next", episodeId: 102, sort: 15, expected: 0 });
  await f.playback.play(fm, 102);
  assert.deepEqual(f.opened, [path.join(f.root, "作品", "作品 - 15 [720p].mkv")]);
  assert.equal(f.rows[1].type, 0);
  assert.equal((await f.playback.cardState(fm)).mode, "played");
  assert.equal(JSON.parse(f.raw()).played[7], 102);
  f.rows[1].type = 2;
  await write(path.join(f.root, "作品", "作品 - 16 [720p].mkv"));
  f.playback.invalidate(7);
  assert.deepEqual(await f.playback.cardState(fm), { mode: "next", episodeId: 103, sort: 16, expected: 0 });
});

test("播放不是下一集的章节时不改变卡片状态", async t => {
  const f = await fixture(t), fm = { bgm_id: 7, collection_updated_at: "a" };
  for (const n of [15, 16]) await write(path.join(f.root, "作品", `作品 - ${n} [720p].mkv`));
  await f.playback.bind(7, { folder: "作品", series: "" });
  await f.playback.play(fm, 103);
  assert.equal(f.opened.length, 1);
  assert.equal(f.playback.data.played[7], undefined);
  assert.deepEqual(await f.playback.cardState(fm), { mode: "next", episodeId: 102, sort: 15, expected: 0 });
});

test("重播已看章节不进入待标记状态", async t => {
  const f = await fixture(t), fm = { bgm_id: 7, collection_updated_at: "a" };
  await write(path.join(f.root, "作品", "作品 - 14 [720p].mkv"));
  await f.playback.bind(7, { folder: "作品", series: "" });
  await f.playback.play(fm, 101);
  assert.equal(f.opened.length, 1);
  assert.equal(JSON.parse(f.raw()).played[7], undefined);
});

test("散放绑定只取同名作品，更改资源目录后报告目录不存在", async t => {
  const f = await fixture(t);
  await write(path.join(f.root, "[Sub] 甲 - 01 [720p].mkv"));
  await write(path.join(f.root, "[Sub] 乙 - 01 [720p].mkv"));
  await f.playback.bind(7, { folder: "", series: "[Sub] 甲" });
  assert.deepEqual((await f.playback.files(7)).files.map(x => x.name), ["[Sub] 甲 - 01 [720p].mkv"]);
  await f.playback.bind(8, { folder: "乙目录", series: "" });
  assert.equal((await f.playback.files(8)).missing, true);
  f.settings.resourceFolder = path.join(f.root, "新目录");
  assert.equal((await f.playback.detailState(7, [])).missing, true);
});

test("拒绝打开目录外文件、非视频和逃逸的符号链接", async t => {
  const f = await fixture(t), outside = await fs.mkdtemp(path.join(os.tmpdir(), "ml-outside-"));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await write(path.join(outside, "a.mkv"));
  await write(path.join(f.root, "b.app"));
  await fs.symlink(path.join(outside, "a.mkv"), path.join(f.root, "c.mkv"));
  await fs.symlink(path.join(f.root, "b.app"), path.join(f.root, "d.mkv"));
  for (const target of [path.join(outside, "a.mkv"), path.join(f.root, "b.app"), path.join(f.root, "c.mkv"), path.join(f.root, "d.mkv")]) {
    await assert.rejects(f.playback.openFile(target), /无法打开视频/);
  }
  assert.deepEqual(f.opened, []);
});

test("系统打开失败时报错，且不记录已播放", async t => {
  const f = await fixture(t), fm = { bgm_id: 7, collection_updated_at: "a" };
  await write(path.join(f.root, "作品", "作品 - 15 [720p].mkv"));
  await f.playback.bind(7, { folder: "作品", series: "" });
  f.playback.openPath = async () => "no handler";
  await assert.rejects(f.playback.play(fm, 102), /无法打开视频/);
  assert.equal(f.playback.data.played[7], undefined);
});

test("数据损坏时停止，不用空数据覆盖；绑定路径不能逃出资源目录", async () => {
  const bad = new P.Playback({ settings: {} }, "x", { io: { read: async () => "{bad", write: async () => assert.fail("不应写入") } });
  await assert.rejects(bad.load(), /无法解析/);
  assert.throws(() => P.validate({ version: 1, bindings: { 1: { folder: "../x", series: "" } }, played: {} }), /格式不正确/);
  assert.throws(() => P.validate({ version: 2, bindings: {}, played: {} }), /格式不正确/);
});

test("资源目录默认在下载根目录的 Downloads，自定义后同时用于下载和扫描", () => {
  const { resourceRoot } = require("../download-model"), { MikanRss } = require("../qbit-rss");
  const settings = { downloadRoot: path.join(path.sep, "v", "AnimeStream"), resourceFolder: "" };
  const rss = new MikanRss({ settings }), custom = path.join(path.sep, "m", "Anime");
  assert.equal(rss.destination, path.join(settings.downloadRoot, "Downloads"));
  settings.resourceFolder = custom;
  assert.equal(rss.destination, custom);
  assert.equal(resourceRoot(settings), custom);
});

test("重载插件时先刷新下载模型，再加载依赖它的播放模块", async () => {
  const main = await fs.readFile(path.join(__dirname, "..", "main.js"), "utf8");
  assert(main.indexOf('"download-model.js"') < main.indexOf('"playback.js"'));
  assert(main.indexOf('"library-store.js"') < main.indexOf('"playback.js"'));
});
