"use strict";

const { transport, LibraryError } = require("./core");
const Details = require("./activity-detail");
const CATEGORIES = { 1: "日常", 2: "维基", 3: "收藏", 4: "进度", 5: "状态与吐槽", 6: "日志", 7: "目录", 8: "人物", 9: "天窗" };
const PAGE_SIZE = 20;

function offsetHours(value) {
  return Number.isInteger(value) && value >= -12 && value <= 14 ? value : 8;
}
function dayKey(seconds, offset = 8) {
  return new Date((seconds + offsetHours(offset) * 3600) * 1000).toISOString().slice(0, 10);
}
function newAccount(identity) {
  if (!Number.isSafeInteger(identity.id) || identity.id <= 0 || !identity.username) throw new LibraryError("时光胶囊账号信息无效");
  return {
    uid: identity.id, username: identity.username, offset: offsetHours(identity.time_offset),
    registrationYear: Number.isFinite(Date.parse(identity.reg_time)) ? Number(dayKey(Date.parse(identity.reg_time) / 1000, identity.time_offset).slice(0, 4)) : null,
    events: {}, complete: false, job: null, lastSyncedAt: null, paused: false
  };
}

class TimelineClient {
  constructor(username, uid, send = transport, { web } = {}) {
    if (!username || !Number.isSafeInteger(uid) || uid <= 0) throw new LibraryError("时光胶囊账号信息无效");
    Object.assign(this, { username, uid, send, web });
  }
  async apiPage(until) {
    const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (until != null) query.set("until", String(until));
    const res = await this.send({
      url: `https://next.bgm.tv/p1/users/${encodeURIComponent(this.username)}/timeline?${query}`,
      headers: { "User-Agent": "AnimeStream/1.7.1 (Obsidian Desktop)", Accept: "application/json" }
    });
    if (res.status < 200 || res.status >= 300) throw new LibraryError(`时光胶囊返回 HTTP ${res.status}，已保留补拉进度，可稍后继续`);
    let rows;
    try { rows = JSON.parse(res.text); } catch { throw new LibraryError("时光胶囊响应格式异常，已停止补拉"); }
    return normalizePage(rows, this.uid, until);
  }
  async page(until) {
    if (!this.web) return this.apiPage(until);
    // P1 may serve an old server-side Redis window even with HTTP caching disabled.
    // Bridge the missing prefix from the public web timeline, then reuse API history.
    if (!this.apiHead || until == null) {
      this.apiHead = await this.apiPage();
      this.webRows = []; this.webFloor = Infinity; this.webNext = 1;
    }
    const api = until == null ? this.apiHead : await this.apiPage(until);
    const ceiling = this.apiHead[0]?.id || 0;
    const bridge = until == null || until > ceiling;
    const merged = () => {
      const values = new Map(this.webRows.filter(e => until == null || e.id < until).map(e => [e.id, e]));
      for (const e of api) values.set(e.id, mergeEvent(e, values.get(e.id))); // Prefer exact API category / timestamp for overlaps.
      return [...values.values()].sort((a, b) => b.id - a.id).slice(0, PAGE_SIZE);
    };
    let rows = merged(), pages = 0;
    while (bridge && this.webNext && (this.webNext === 1 || rows.length < PAGE_SIZE || this.webFloor > rows.at(-1).id)) {
      if (++pages > 2000) throw new LibraryError("网页活动补拉超过分页上限，已保留检查点");
      const result = await this.web.page(this.webNext);
      const older = result.rows.filter(e => e.id < this.webFloor);
      if (result.rows.length && !older.length) throw new LibraryError("网页活动分页未向前推进，已停止补拉");
      this.webRows.push(...older);
      if (older.length) this.webFloor = Math.min(...older.map(e => e.id));
      this.webNext = result.nextPage;
      rows = merged();
    }
    this.webRows = this.webRows.filter(e => !rows.length || e.id < rows.at(-1).id);
    return normalizePage(rows.map(e => ({ ...e, uid: this.uid })), this.uid, until);
  }
}

function webTimestamp(value, offset = 8) {
  // bgm.tv 网页不补零，例如 "2026-11-1 9:05"。
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value || "");
  if (!m) throw new LibraryError("网页活动时间格式异常，已停止补拉");
  const [, y, mon, d, h, min, s = "0"] = m.map((part, i) => i > 1 && part !== undefined ? part.padStart(2, "0") : part);
  const ms = Date.UTC(+y, +mon - 1, +d, +h, +min, +s);
  if (new Date(ms).toISOString().slice(0, 19) !== `${y}-${mon}-${d}T${h}:${min}:${s.padStart(2, "0")}`) {
    throw new LibraryError("网页活动时间无效，已停止补拉");
  }
  return ms / 1000 - offsetHours(offset) * 3600;
}

function parseWebPage(doc, username, uid, offset = 8, page = 1) {
  const error = () => new LibraryError("网页时光胶囊结构或账号异常，已保留记录，请稍后重试");
  const profile = doc.querySelector("#headerProfile .headerAvatar a.avatar");
  const root = doc.querySelector("#timeline");
  const url = href => new URL(href || "", "https://bgm.tv");
  const belongs = (href, suffix = "") => {
    const target = url(href);
    return target.origin === "https://bgm.tv" && decodeURIComponent(target.pathname) === `/user/${username}${suffix}`;
  };
  if (!profile || !belongs(profile.getAttribute("href")) || !root) throw error();
  const items = [...root.querySelectorAll("li[id^='tml_']")];
  if (!items.length && !/暂无|没有|空空/.test(root.textContent)) throw error();
  const rows = items.map(item => {
    const id = /^tml_(\d+)$/.exec(item.id), time = item.querySelector(".post_actions.date .titleTip[title]");
    if (!id || !time) throw error();
    const info = item.querySelector(".info_full, .info"), text = info?.textContent.trim() || "";
    const paths = [...(info?.querySelectorAll("a[href]") || [])].map(a => url(a.getAttribute("href")).pathname);
    let cat = 0;
    if (paths.some(p => /^\/subject\/ep\/\d+$/.test(p)) || /^(看过|听过|读过|玩过).*?(第?\s*\d+\s*[话集章卷]|ep\.)/i.test(text)) cat = 4;
    else if (/^(想[看读听玩]|在[看读听玩]|[看读听玩]过|收藏|搁置|抛弃|完成)/.test(text) && paths.some(p => /^\/subject\/\d+$/.test(p))) cat = 3;
    else if (paths.some(p => /^\/blog\/\d+$/.test(p))) cat = 6;
    else if (paths.some(p => /^\/index\/\d+$/.test(p))) cat = 7;
    else if (paths.some(p => /^\/(character|person)\/\d+$/.test(p))) cat = 8;
    const detail = Details.fromWeb(info, cat);
    return { id: Number(id[1]), uid, createdAt: webTimestamp(time.title, offset), cat, ...(detail ? { detail } : {}) };
  });
  const normalized = normalizePage(rows, uid);
  const next = [...root.querySelectorAll(".page_inner a[href]")].find(a =>
    belongs(a.getAttribute("href"), "/timeline") && url(a.getAttribute("href")).searchParams.get("page") === String(page + 1));
  return { rows: normalized, nextPage: next ? page + 1 : null };
}

class WebTimelineClient {
  constructor(username, uid, send, parseDocument, offset = 8) {
    Object.assign(this, { username, uid, send, parseDocument, offset });
  }
  async page(page) {
    const query = new URLSearchParams({ type: "all", page: String(page) });
    const res = await this.send({
      url: `https://bgm.tv/user/${encodeURIComponent(this.username)}/timeline?${query}`,
      headers: { "User-Agent": "AnimeStream/1.7.1 (Obsidian Desktop)", Accept: "text/html" }
    });
    if (res.status !== 200) throw new LibraryError(`网页时光胶囊返回 HTTP ${res.status}，已保留补拉进度`);
    return parseWebPage(this.parseDocument(res.text), this.username, this.uid, this.offset, page);
  }
}

function normalizePage(rows, uid, until) {
  if (!Array.isArray(rows) || rows.length > PAGE_SIZE) throw new LibraryError("时光胶囊分页格式异常");
  const seen = new Set();
  return rows.map(row => {
    if (!row || !Number.isSafeInteger(row.id) || row.id <= 0 || row.uid !== uid ||
        !Number.isSafeInteger(row.createdAt) || row.createdAt < 0 || row.createdAt > 253402300799 ||
        !Number.isInteger(row.cat) || row.cat < 0 || seen.has(row.id) ||
        (until != null && row.id >= until)) throw new LibraryError("时光胶囊账号或分页游标异常，已停止补拉");
    seen.add(row.id);
    const detail = Details.normalize(row.detail) || Details.fromApi(row);
    return { id: row.id, createdAt: row.createdAt, cat: row.cat, ...(detail ? { detail } : {}) };
  }).sort((a, b) => b.id - a.id);
}

function mergeEvent(event, previous) {
  const current = Details.normalize(event.detail), old = Details.normalize(previous?.detail);
  const detail = current || (event.cat === previous?.cat ? old : null);
  if (current && old && !current.subjects.length && old.subjects.length) {
    return { ...event, detail: { ...(event.cat === previous?.cat ? old : {}), ...current, subjects: old.subjects } };
  }
  return { ...event, ...(detail ? { detail } : {}) };
}

function startJob(account, full = false, details = false) {
  if (account.job) return;
  const latest = Object.values(account.events).reduce((n, e) => Math.max(n, e.id), 0);
  account.job = { until: null, stopAt: full || !account.complete ? 0 : latest, seen: {}, pages: 0, startedAt: new Date().toISOString() };
  if (details) account.job.detailsVersion = Details.VERSION;
}

function acceptPage(account, rows) {
  const job = account.job;
  if (!job) throw new LibraryError("时光胶囊补拉任务未初始化");
  const normalized = normalizePage(rows.map(row => ({ ...row, uid: row.uid ?? account.uid })), account.uid, job.until);
  for (const event of normalized) {
    account.events[event.id] = mergeEvent(event, account.events[event.id]);
    job.seen[event.id] = true;
  }
  job.pages++;
  const floor = normalized.length ? normalized[normalized.length - 1].id : 0;
  if (!normalized.length || (job.stopAt > 0 && floor <= job.stopAt)) {
    // 仅在整段翻页完成后清理该范围内已被远端删除的胶囊。
    for (const id of Object.keys(account.events)) {
      if (Number(id) >= floor && !Object.hasOwn(job.seen, id)) delete account.events[id];
    }
    if (!normalized.length) account.complete = true;
    if (job.stopAt === 0) {
      account.lastHistorySync = new Date().toISOString();
      if (job.detailsVersion === Details.VERSION) account.detailsVersion = Details.VERSION;
    }
    account.lastSyncedAt = new Date().toISOString();
    account.job = null;
    return true;
  }
  job.until = floor;
  return false;
}

async function syncTimeline(account, client, {
  full = false, details = false, persist = async () => {}, cancelled = () => false,
  delay = ms => new Promise(resolve => setTimeout(resolve, ms)), pageDelay = 750, maxPages = 2000
} = {}) {
  if (client.uid !== account.uid) throw new LibraryError("时光胶囊账号不一致");
  if (cancelled()) return { complete: false, paused: true, pages: 0 };
  startJob(account, full, details);
  await persist();
  let pages = 0;
  while (pages < maxPages && !cancelled()) {
    if (pages) await delay(pageDelay);
    if (cancelled()) break;
    const rows = await client.page(account.job.until);
    if (cancelled()) break;
    // 先保存完整检查点，再让调用者观察任务完成；写盘失败不跳过这一页。
    const next = JSON.parse(JSON.stringify(account));
    const finished = acceptPage(next, rows);
    const previous = { ...account };
    Object.assign(account, next);
    try { await persist(); }
    catch (e) { Object.assign(account, previous); throw e; }
    pages++;
    if (finished) return { complete: true, full: account.complete && next.job === null && previous.job.stopAt === 0, pages };
  }
  return { complete: false, paused: true, pages };
}

function calendar(account, year, now = Date.now() / 1000) {
  if (!Number.isInteger(year) || year < 1970 || year > 9998) throw new LibraryError("年份无效");
  const offset = offsetHours(account?.offset), today = dayKey(now, offset), days = {};
  for (const event of Object.values(account?.events || {})) {
    const date = dayKey(event.createdAt, offset);
    if (!date.startsWith(`${year}-`) || date > today) continue;
    const item = days[date] ||= { count: 0, categories: {} };
    item.count++;
    item.categories[event.cat] = (item.categories[event.cat] || 0) + 1;
  }
  const first = Date.UTC(year, 0, 1), last = Date.UTC(year, 11, 31), step = 86400000;
  const start = first - new Date(first).getUTCDay() * step;
  const weeks = Math.ceil(((last - start) / step + 1) / 7);
  const cells = [], months = [];
  let total = 0, activeDays = 0, longestStreak = 0, streak = 0;
  for (let i = 0; i < weeks * 7; i++) {
    const ms = start + i * step, date = new Date(ms).toISOString().slice(0, 10);
    const outside = ms < first || ms > last, future = date > today, value = days[date];
    const count = !outside && !future ? value?.count || 0 : 0;
    if (!outside && !future) {
      total += count;
      if (count) { activeDays++; streak++; longestStreak = Math.max(longestStreak, streak); } else streak = 0;
    }
    if (!outside && date.endsWith("-01")) months.push({ month: new Date(ms).getUTCMonth() + 1, column: Math.floor(i / 7) + 1 });
    cells.push({
      date, count, categories: value?.categories || {}, outside, future, known: account?.complete === true,
      level: count === 0 ? 0 : count <= 2 ? 1 : count <= 5 ? 2 : count <= 9 ? 3 : 4
    });
  }
  return { year, today, weeks, cells, months, total, activeDays, longestStreak, offset };
}

function availableYears(account, now = Date.now() / 1000) {
  const current = Number(dayKey(now, account?.offset).slice(0, 4));
  let oldest = account?.registrationYear || current;
  for (const event of Object.values(account?.events || {})) oldest = Math.min(oldest, Number(dayKey(event.createdAt, account.offset).slice(0, 4)));
  oldest = Math.max(1970, Math.min(oldest, current));
  return Array.from({ length: current - oldest + 1 }, (_, i) => current - i);
}

function activityRecords(account, year, now = Date.now() / 1000) {
  if (!Number.isInteger(year) || year < 1970 || year > 9998) throw new LibraryError("年份无效");
  const offset = offsetHours(account?.offset), today = dayKey(now, offset);
  const events = Object.values(account?.events || {}).map(event => {
    const local = new Date((event.createdAt + offset * 3600) * 1000).toISOString();
    return { ...event, date: local.slice(0, 10), time: local.slice(11, 16) };
  }).filter(event => event.date.startsWith(`${year}-`) && event.date <= today)
    .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
  const currentYear = Number(today.slice(0, 4));
  const count = year < currentYear ? 12 : year === currentYear ? Number(today.slice(5, 7)) : 0;
  const months = Array.from({ length: count }, (_, i) => `${year}-${String(count - i).padStart(2, "0")}`);
  return { events, months, today, offset };
}

function validateCache(cache) {
  if (!cache || cache.version !== 1 || !cache.accounts || !cache.bindings) throw new LibraryError("时光胶囊缓存格式无效，请保留文件并检查");
  for (const [id, account] of Object.entries(cache.accounts)) {
    if (String(account.uid) !== id || !Number.isSafeInteger(account.uid) || account.uid <= 0 ||
        typeof account.username !== "string" || !account.events || typeof account.complete !== "boolean") throw new LibraryError("时光胶囊缓存账号无效");
    for (const [eventID, event] of Object.entries(account.events)) {
      if (String(event.id) !== eventID) throw new LibraryError("时光胶囊缓存记录无效");
      normalizePage([{ ...event, uid: account.uid }], account.uid);
    }
    if (account.job && ((!Number.isSafeInteger(account.job.until) && account.job.until !== null) ||
        !Number.isSafeInteger(account.job.stopAt) || !account.job.seen || !Number.isInteger(account.job.pages))) {
      throw new LibraryError("时光胶囊缓存检查点无效");
    }
  }
  return cache;
}

module.exports = { CATEGORIES, PAGE_SIZE, DETAILS_VERSION: Details.VERSION, TimelineClient, WebTimelineClient, parseWebPage, webTimestamp, normalizePage, newAccount, startJob, acceptPage, syncTimeline, calendar, availableYears, activityRecords, dayKey, offsetHours, validateCache };
