"use strict";

const { LibraryError, mediaInfo, TYPES } = require("./core");
const Airing = require("./episode-airing");
const SORTS = { score: "评价", collected: "收藏时间", released: "发售日", title: "名称" };
const PERSONAL_FIELDS = ["bangumi_tags", "bangumi_comment", "bangumi_private", "collection_updated_at"];

function personalFields(collection) {
  const result = {};
  if (Object.hasOwn(collection, "tags")) {
    if (!Array.isArray(collection.tags) || collection.tags.some(tag => typeof tag !== "string")) throw new LibraryError("Bangumi 个人标签格式异常，已保留本地资料");
    result.bangumi_tags = [...new Set(collection.tags.filter(tag => tag.trim()))];
  }
  if (Object.hasOwn(collection, "comment")) {
    if (collection.comment !== null && typeof collection.comment !== "string") throw new LibraryError("Bangumi 个人吐槽格式异常，已保留本地资料");
    result.bangumi_comment = collection.comment ?? "";
  }
  if (Object.hasOwn(collection, "private")) {
    if (typeof collection.private !== "boolean") throw new LibraryError("Bangumi 收藏可见性格式异常，已保留本地资料");
    result.bangumi_private = collection.private;
  }
  if (Object.hasOwn(collection, "updated_at")) {
    if (typeof collection.updated_at !== "string" || !Number.isFinite(Date.parse(collection.updated_at))) throw new LibraryError("Bangumi 收藏记录时间格式异常，已保留本地资料");
    result.collection_updated_at = collection.updated_at;
  }
  return result;
}

// 只记录未抛弃的本篇章节首播日期，追番栏据此判断已到首播日但未看过的集数。
function episodeAirdates(episodes) {
  const result = {};
  for (const row of episodes || []) {
    const ep = row?.episode;
    if (ep?.type === 0 && row.type !== 3 && Number.isSafeInteger(ep.id) && ep.id > 0 && Airing.validDate(ep.airdate)) result[ep.id] = ep.airdate;
  }
  return result;
}
function newEpisodeCount(fm, now = Date.now()) {
  const airdates = fm?.episode_airdates;
  if (!airdates || typeof airdates !== "object" || !Array.isArray(fm.watched_episode_ids)) return 0;
  const watched = new Set(fm.watched_episode_ids);
  return Object.entries(airdates).filter(([id, date]) => !watched.has(Number(id)) && Airing.state(date, now) === "aired").length;
}
// 放送中：本篇还有未到首播日的章节，或最近一集在 14 天内首播；早已完结的作品积压再多也不算新集。
const AIRING_DAYS = 14;
function isAiring(fm, now = Date.now()) {
  const dates = Object.values(fm?.episode_airdates && typeof fm.episode_airdates === "object" ? fm.episode_airdates : {}).filter(Airing.validDate);
  if (!dates.length) return false;
  const since = new Date(now + 8 * 3600000 - AIRING_DAYS * 86400000).toISOString().slice(0, 10);
  return dates.reduce((a, b) => a > b ? a : b) >= since;
}
function hasNewEpisodes(fm, now = Date.now()) { return isAiring(fm, now) && newEpisodeCount(fm, now) > 0; }
// 放送中且有已到首播日未看集数的作品排前；组内保持今天更新、收藏记录时间、ID 的原顺序。
function sortWatching(entries, { schedule = new Map(), now = Date.now() } = {}) {
  const today = new Date(now + 8 * 3600000).getUTCDay() || 7;
  const updated = fm => Date.parse(fm.collection_updated_at || "") || 0;
  const fresh = new Map(entries.map(({ fm }) => [fm.bgm_id, hasNewEpisodes(fm, now)]));
  return [...entries].sort(({ fm: a }, { fm: b }) => fresh.get(b.bgm_id) - fresh.get(a.bgm_id) ||
    (schedule.get(b.bgm_id) === today) - (schedule.get(a.bgm_id) === today) || updated(b) - updated(a) || a.bgm_id - b.bgm_id);
}

function tags(fm) { return Array.isArray(fm.bangumi_tags) ? [...new Set(fm.bangumi_tags.filter(t => typeof t === "string" && t.trim()))] : []; }
function dateValue(value) { const n = Date.parse(value || ""); return Number.isFinite(n) ? n : null; }
function collectionDate(fm) {
  const time = dateValue(fm.collection_updated_at);
  return time === null ? "" : new Date(time + 8 * 3600000).toISOString().slice(0, 10);
}
const compareTitles = (a, b) => String(a.title || a.original_title || "").localeCompare(String(b.title || b.original_title || ""), "zh-CN", { numeric: true });
function sortEntries(entries, sort = "collected", direction = "desc") {
  if (!Object.hasOwn(SORTS, sort)) sort = "collected";
  const sign = direction === "asc" ? 1 : -1;
  return [...entries].sort((left, right) => {
    const a = left.fm, b = right.fm;
    if (sort === "title") return sign * compareTitles(a, b) || a.bgm_id - b.bgm_id;
    const value = fm => sort === "score" ? Number(fm.score) > 0 ? Number(fm.score) : null
      : dateValue(sort === "collected" ? fm.collection_updated_at : fm.air_date);
    const x = value(a), y = value(b);
    if (x === null && y !== null) return 1;
    if (y === null && x !== null) return -1;
    return (x !== null && y !== null ? sign * (x - y) : 0) || compareTitles(a, b) || a.bgm_id - b.bgm_id;
  });
}
function queryEntries(entries, { type = 0, status = "全部", query = "", tag = "", sort = "collected", direction = "desc" } = {}) {
  const base = entries.filter(({ fm }) => (!type || mediaInfo(fm).id === type) && (status === "全部" || TYPES[fm.status] === status));
  const counts = new Map();
  for (const { fm } of base) for (const value of tags(fm)) counts.set(value, (counts.get(value) || 0) + 1);
  const availableTags = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN", { numeric: true }));
  const search = query.trim().toLocaleLowerCase();
  return {
    tags: availableTags,
    rows: sortEntries(base.filter(({ fm }) => (!tag || tags(fm).includes(tag)) &&
      (!search || `${fm.title || ""} ${fm.original_title || ""}`.toLocaleLowerCase().includes(search))), sort, direction)
  };
}

module.exports = { SORTS, PERSONAL_FIELDS, personalFields, episodeAirdates, newEpisodeCount, isAiring, hasNewEpisodes, sortWatching, tags, collectionDate, queryEntries, sortEntries };
