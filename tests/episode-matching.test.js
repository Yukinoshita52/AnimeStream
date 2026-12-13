"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os");
const P = require("../playback");

async function folder(t, names) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ml-matching-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const name of names) await fs.writeFile(path.join(root, name), "");
  return { root, files: await P.scanFolder(root) };
}
const main = (id, sort, ep) => ({ type: 0, episode: { id, type: 0, sort, ep } });
const byId = (map, id) => map.get(id)?.name;

const chitose = ["13.5", "14", "15", "16"].map(n => `[ANi] 彈珠汽水瓶裡的千歲同學 - ${n} [1080P][Baha][WEB-DL][AAC AVC][CHT].mp4`);
const chitoseRows = [...Array.from({ length: 12 }, (_, i) => main(1746120 + i, 14 + i, 1 + i)),
  { type: 0, episode: { id: 1746132, type: 1, sort: 13.5, ep: 0 } }];

test("#3 小数集号关联到特别篇，本篇照常关联", async t => {
  const { files } = await folder(t, chitose);
  const result = P.matchEpisodes(files, chitoseRows);
  assert.equal(result.unmatched, 0);
  assert.match(byId(result.files, 1746132), / - 13\.5 /);
  for (const [i, n] of [14, 15, 16].entries()) assert.match(byId(result.files, 1746120 + i), new RegExp(` - ${n} `));
  assert.equal(result.files.size, 4);
});

test("#3 文件编号同时存在于本篇和特别篇时按本篇处理，不静默配到特别篇", () => {
  const rows = [main(1, 1, 1), main(2, 2, 2), { type: 0, episode: { id: 9, type: 1, sort: 1, ep: 0 } }];
  const result = P.matchEpisodes([{ number: 1, revision: 1, mtimeMs: 1 }], rows);
  assert.equal(result.files.has(1), true);
  assert.equal(result.files.has(9), false);
});

const sbr = n => `[Sakurato] Steel Ball Run： JoJo no Kimyou na Bouken [${String(n).padStart(2, "0")}][HEVC-10bit 1080P AAC][CHS&CHT].mkv`;
const sbrSeven = [1, 2, 3, 4, 5, 6, 7].map(sbr);
const sbrEight = [...sbrSeven, "[Sakurato] Steel Ball Run： JoJo no Kimyou na Bouken [06][AVC-8bit 1080P AAC][CHT].mp4"];
const sbrRows = Array.from({ length: 11 }, (_, i) => main(1716912 + i, 2 + i, 1 + i));
const SBR_EP8 = 1716918;

for (const [label, names] of [["删除前 8 个文件", sbrEight], ["删除后或直接 7 个文件", sbrSeven]]) {
  test(`#4 ${label}：编号方式不确定时不整体偏移，第 8 集不可播放`, async t => {
    const { files } = await folder(t, names);
    const result = P.matchEpisodes(files, sbrRows);
    assert.equal(result.files.has(SBR_EP8), false);
    assert.equal(result.files.size, 0);
    assert.equal(result.ambiguous, files.length);
    assert.equal(result.unmatched, files.length);
  });
  test(`#4 ${label}：确认为连续编号后 02–07 对应 sort 2–7，01 不挪到 sort 2`, async t => {
    const { files } = await folder(t, names);
    const result = P.matchEpisodes(files, sbrRows, "sort");
    for (let n = 2; n <= 7; n++) assert.match(byId(result.files, 1716912 + n - 2), new RegExp(`\\[0${n}\\]`));
    assert.equal(result.files.has(SBR_EP8), false);
    assert.equal(result.unmatched, 1);
    assert.equal(result.files.size, 6);
  });
}

test("#4 确认的编号方式保存在绑定里，播放第 8 集不会把 [07] 交给播放器", async t => {
  const { root } = await folder(t, []);
  await fs.mkdir(path.join(root, "SBR"));
  for (const name of sbrSeven) await fs.writeFile(path.join(root, "SBR", name), "");
  const opened = [];
  let raw = null;
  const plugin = { settings: { downloadRoot: root, resourceFolder: root }, clientForWrite: async () => ({ episodes: async () => sbrRows }) };
  const playback = new P.Playback(plugin, "unused", { io: { read: async () => raw, write: async text => { raw = text; } }, openPath: async target => { opened.push(target); return ""; } });
  const fm = { bgm_id: 639938, collection_updated_at: "a" };
  await playback.bind(639938, { folder: "SBR", series: "" });
  await assert.rejects(playback.play(fm, SBR_EP8), /找不到这一集/);
  assert.equal((await playback.detailState(639938, sbrRows)).ambiguous, 7);
  await playback.setNumbering(639938, "sort");
  assert.equal(JSON.parse(raw).bindings[639938].numbering, "sort");
  await assert.rejects(playback.play(fm, SBR_EP8), /找不到这一集/);
  await playback.play(fm, SBR_EP8 - 1);
  assert.deepEqual(opened.map(p => path.basename(p)), [sbr(7)]);
  await playback.bind(639938, { folder: "SBR", series: "" });
  assert.equal(playback.numbering(639938), "sort", "同目录重新绑定应保留编号方式");
  await playback.bind(639938, { folder: "其他", series: "" });
  assert.equal(playback.numbering(639938), "auto", "换目录后恢复自动判断");
  await playback.bind(639938, { folder: "SBR", series: "" });
  await playback.setNumbering(639938, "sort");
  await playback.setNumbering(639938, "auto");
  assert.equal(JSON.parse(raw).bindings[639938].numbering, undefined);
  await assert.rejects(playback.setNumbering(639938, "bad"), /编号方式无效/);
});

const aoHako = [
  "[Tsukigakirei] Ao no Hako - 26 [WebRip][HEVC-10bit 1080p][CHS&JPN].mkv",
  "[Tsukigakirei] Ao no Hako - 27 [WebRip][HEVC-10bit 1080p][CHS&JPN].mkv",
  "[Tsukigakirei] Ao no Hako Season 2 - 03 [WebRip][HEVC-10bit 1080p][CHS&JPN].mkv",
  "[Tsukigakirei] Ao no Hako Season 2 - 03 [WebRip][HEVC-10bit 1080p][CHT&JPN].mkv",
  "[Tsukigakirei] Ao no Hako Season 2 - 04 [WebRip][HEVC-10bit 1080p][CHS&JPN].mkv"
];
const aoRows = Array.from({ length: 12 }, (_, i) => main(1738523 + i, 26 + i, 1 + i));

test("#5 同目录混用连续序号和带季号的季内集数时分别关联", async t => {
  const { files } = await folder(t, aoHako);
  const result = P.matchEpisodes(files, aoRows);
  assert.equal(result.unmatched, 0);
  assert.equal(result.files.size, 4);
  assert.match(byId(result.files, 1738523), / - 26 /);
  assert.match(byId(result.files, 1738524), / - 27 /);
  assert.match(byId(result.files, 1738525), /Season 2 - 03/);
  assert.match(byId(result.files, 1738526), /Season 2 - 04/);
});

test("#5 未标季号的编号在两种解释下平票时只关联无争议的文件", () => {
  const file = number => ({ number, revision: 1, mtimeMs: 1 });
  const result = P.matchEpisodes([file(3), file(26)], aoRows);
  assert.equal(result.files.get(1738523).number, 26);
  assert.equal(result.files.get(1738525).number, 3);
  const tie = P.matchEpisodes([file(26), file(27), file(3), file(4)], Array.from({ length: 30 }, (_, i) => main(i + 1, 26 + i, 1 + i)));
  assert.equal(tie.files.size, 4);
});

test("自动判断没有歧义时仍可手动指定编号方式；sort 与 ep 一致的作品不需要", () => {
  const one = P.matchEpisodes([{ number: 1, revision: 1, mtimeMs: 1 }], sbrRows);
  assert.equal(one.ambiguous, 0);
  assert.equal(one.choosable, true);
  assert.equal(P.matchEpisodes([{ number: 1, revision: 1, mtimeMs: 1 }], [main(1, 1, 1)]).choosable, false);
});

test("多个特别篇编号相同时记为待确认，不任选一个", () => {
  const rows = [main(1, 2, 1), ...[8, 9].map(id => ({ type: 0, episode: { id, type: 1, sort: 20, ep: 0 } }))];
  const result = P.matchEpisodes([{ number: 20, revision: 1, mtimeMs: 1 }], rows);
  assert.equal(result.files.size, 0);
  assert.equal(result.ambiguous, 1);
});
