"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const D = require("../collection-data");
const entry = (id, extra = {}) => ({ fm: { bgm_id: id, title: `作品 ${id}`, media_type: "anime", subject_type: 2, status: "已看", ...extra } });
const ids = rows => rows.map(e => e.fm.bgm_id);

test("只保存个人标签与吐槽，不取公共标签，保留原文、可见性和记录时间", () => {
  const remote = { tags: ["校园青春成长", "纯爱", "纯爱"], comment: " 第一行\n第二行 <script>原文</script> ", private: true,
    updated_at: "2026-10-22T23:52:46+08:00", subject: { tags: [{ name: "京阿尼" }] } };
  const fields = D.personalFields(remote);
  assert.deepEqual(fields.bangumi_tags, ["校园青春成长", "纯爱"]);
  assert.equal(fields.bangumi_comment, remote.comment);
  assert.equal(fields.bangumi_private, true);
  assert.equal(fields.collection_updated_at, remote.updated_at);
  remote.tags.push("TV"); assert.equal(fields.bangumi_tags.length, 2);
  assert.deepEqual(D.personalFields({ subject: { tags: [{ name: "公共标签" }] } }), {});
});

test("缺失字段不清除旧值，显式空标签和空吐槽可同步清除，异常格式停止", () => {
  assert.deepEqual(D.personalFields({}), {});
  assert.deepEqual(D.personalFields({ tags: [], comment: null, private: false }), { bangumi_tags: [], bangumi_comment: "", bangumi_private: false });
  for (const invalid of [{ tags: "TV" }, { tags: [{ name: "公共标签" }] }, { comment: 42 }, { private: 1 }, { updated_at: "bad-date" }]) {
    assert.throws(() => D.personalFields(invalid), /格式异常/);
  }
});

test("评价、收藏记录时间、发售日及名称排序独立，缺失值始终置后", () => {
  const data = [entry(1, { title: "作品 10", score: 5, collection_updated_at: "2026-01-01T00:00:00Z", air_date: "2026-03-01" }),
    entry(2, { title: "作品 2", score: 9, collection_updated_at: "2026-02-01T00:00:00Z", air_date: "2026-01-01" }),
    entry(3, { title: "作品 30", score: 0 })];
  assert.deepEqual(ids(D.sortEntries(data, "score", "desc")), [2, 1, 3]);
  assert.deepEqual(ids(D.sortEntries(data, "score", "asc")), [1, 2, 3]);
  assert.deepEqual(ids(D.sortEntries(data, "collected", "desc")), [2, 1, 3]);
  assert.deepEqual(ids(D.sortEntries(data, "released", "desc")), [1, 2, 3]);
  assert.deepEqual(ids(D.sortEntries(data, "title", "asc")), [2, 1, 3]);
  assert.deepEqual(ids(data), [1, 2, 3], "排序不修改原数据数组");
});

test("同分同日期采用稳定名称与 ID 排序，分页不因相同排序值跳动", () => {
  const data = [entry(3, { title: "相同", score: 8 }), entry(1, { title: "相同", score: 8 }), entry(2, { title: "相同", score: 8 })];
  assert.deepEqual(ids(D.sortEntries(data, "score")), [1, 2, 3]);
  assert.deepEqual(ids(D.sortEntries(data, "released")), [1, 2, 3]);
});

test("动画与书籍按完成状态分别查询，个人标签计数仅限当前分类", () => {
  const data = [entry(1, { bangumi_tags: ["纯爱", "纯爱"] }), entry(2, { status: "在看", bangumi_tags: ["进行中专用"] }),
    entry(3, { media_type: "book", subject_type: 1, status: "读过", bangumi_tags: ["漫画"] }), entry(4, { tags: ["media/anime"] })];
  assert.deepEqual(ids(D.queryEntries(data, { type: 2, status: 2 }).rows), [1, 4]);
  assert.deepEqual(D.queryEntries(data, { type: 2, status: 2 }).tags, [["纯爱", 1]]);
  assert.deepEqual(ids(D.queryEntries(data, { type: 1, status: 2 }).rows), [3]);
  assert.deepEqual(D.queryEntries(data, { type: 1, status: 2 }).tags, [["漫画", 1]]);
});

test("标签精确筛选与原名搜索叠加，无匹配标签返回零项", () => {
  const data = [entry(1, { original_title: "Original", bangumi_tags: ["纯爱"] }), entry(2, { bangumi_tags: ["非纯爱"] })];
  assert.deepEqual(ids(D.queryEntries(data, { tag: "纯爱", query: "ORIGINAL" }).rows), [1]);
  assert.equal(D.queryEntries(data, { tag: "没有此标签" }).rows.length, 0);
});

test("收藏日期按 UTC+8 显示，不以本地同步时间冒充收藏时间", () => {
  assert.equal(D.collectionDate({ collection_updated_at: "2026-10-22T16:30:00Z" }), "2026-10-23");
  assert.equal(D.collectionDate({ synced_at: "2026-10-22T16:30:00Z" }), "");
});

test("追番首播日期只记录未抛弃的本篇章节，忽略无效日期", () => {
  const rows = [
    { type: 2, episode: { id: 11, type: 0, airdate: "2026-10-01" } },
    { type: 0, episode: { id: 12, type: 0, airdate: "2026-10-08" } },
    { type: 3, episode: { id: 13, type: 0, airdate: "2026-10-15" } },
    { type: 0, episode: { id: 14, type: 0, airdate: "" } },
    { type: 0, episode: { id: 15, type: 0, airdate: "2026-02-30" } },
    { type: 0, episode: { id: 91, type: 1, airdate: "2026-10-01" } }
  ];
  assert.deepEqual(D.episodeAirdates(rows), { 11: "2026-10-01", 12: "2026-10-08" });
  assert.deepEqual(D.episodeAirdates(undefined), {});
});

test("新集数按 UTC+8 首播日判断，未来与未知日期不算，缺少观看记录时不猜", () => {
  const now = Date.parse("2026-11-07T16:30:00Z"); // UTC+8 已是 11-08
  const fm = { episode_airdates: { 1: "2026-11-01", 2: "2026-11-08", 3: "2026-11-15" }, watched_episode_ids: [1] };
  assert.equal(D.newEpisodeCount(fm, now), 1);
  assert.equal(D.newEpisodeCount(fm, Date.parse("2026-11-07T15:59:00Z")), 0);
  assert.equal(D.newEpisodeCount({ ...fm, watched_episode_ids: [1, 2] }, now), 0);
  assert.equal(D.newEpisodeCount({ episode_airdates: fm.episode_airdates }, now), 0);
  assert.equal(D.newEpisodeCount({ watched_episode_ids: [] }, now), 0);
});

test("只有放送中的作品算有新集：有未到首播日的集或最近一集在 14 天内首播", () => {
  const now = Date.parse("2026-11-07T04:00:00Z"); // UTC+8 11-07
  const old = { episode_airdates: { 1: "2012-04-22", 2: "2012-04-29" }, watched_episode_ids: [] };
  assert.equal(D.newEpisodeCount(old, now), 2);
  assert.equal(D.isAiring(old, now), false);
  assert.equal(D.hasNewEpisodes(old, now), false);
  const airing = { episode_airdates: { 1: "2026-10-01", 2: "2026-11-01", 3: "2026-11-15" }, watched_episode_ids: [1] };
  assert.equal(D.hasNewEpisodes(airing, now), true);
  const ended = { episode_airdates: { 1: "2026-10-17", 2: "2026-10-24" }, watched_episode_ids: [] };
  assert.equal(D.isAiring(ended, now), true);
  assert.equal(D.isAiring(ended, Date.parse("2026-11-07T16:00:00Z")), false); // UTC+8 11-08 已超过 14 天
  assert.equal(D.isAiring({ episode_airdates: {} }, now), false);
  assert.equal(D.isAiring({}, now), false);
});

test("追番排序：有新集未看排前，组内保持今天更新、收藏时间、ID 的原顺序且稳定", () => {
  const now = Date.parse("2026-11-07T04:00:00Z"), today = 6; // UTC+8 周六
  const make = (id, aired, watched, updated) => ({ fm: { bgm_id: id, episode_airdates: aired, watched_episode_ids: watched, collection_updated_at: updated } });
  const rows = [
    make(1, { 10: "2026-11-01" }, [10], "2026-11-06T00:00:00Z"),
    make(2, { 20: "2026-11-01", 21: "2026-11-14" }, [20], "2026-11-01T00:00:00Z"),
    make(3, { 30: "2026-11-07" }, [], "2026-10-01T00:00:00Z"),
    make(4, { 40: "2026-10-31" }, [], "2026-11-05T00:00:00Z"),
    make(5, {}, [], "2026-11-07T00:00:00Z"),
    make(6, { 60: "2026-10-31" }, [], "2026-11-05T00:00:00Z")
  ];
  const schedule = new Map([[2, today], [3, today]]);
  const order = D.sortWatching(rows, { schedule, now });
  assert.deepEqual(ids(order), [3, 4, 6, 2, 5, 1]);
  assert.deepEqual(ids(D.sortWatching([...rows].reverse(), { schedule, now })), ids(order));
  rows[3].fm.watched_episode_ids = [40];
  assert.deepEqual(ids(D.sortWatching(rows, { schedule, now })), [3, 6, 2, 5, 1, 4]);
  rows[3].fm.watched_episode_ids = [];
  assert.equal(ids(D.sortWatching(rows, { schedule, now }))[1], 4);
  assert.deepEqual(ids(rows), [1, 2, 3, 4, 5, 6]);
});
