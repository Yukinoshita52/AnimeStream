"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { LibraryError, mediaInfo, TYPES } = require("./core");

const CALENDAR_TTL = 3600000, RETRY_DELAY = 300000;
const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const empty = () => ({ version: 1, updatedAt: 0, calendar: [], details: [] });
const validId = id => Number.isSafeInteger(id) && id > 0;

function watching(entries) { return entries.filter(({ fm }) => mediaInfo(fm).id === 2 && TYPES[fm.status] === 3); }
function normalizeCalendar(days) {
  if (!Array.isArray(days) || days.length !== 7) throw new LibraryError("放送表格式异常，已保留上次缓存");
  const seen = new Set(), items = new Set(), result = [];
  for (const day of days) {
    const weekday = day?.weekday?.id;
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7 || seen.has(weekday) || !Array.isArray(day.items)) throw new LibraryError("放送表星期格式异常，已保留上次缓存");
    seen.add(weekday);
    for (const item of day.items) {
      if (!validId(item?.id)) throw new LibraryError("放送条目 ID 异常，已保留上次缓存");
      if (item.type !== 2) continue;
      const key = `${item.id}:${weekday}`;
      if (!items.has(key)) { result.push({ id: item.id, weekday }); items.add(key); }
    }
  }
  return result;
}
function validateCache(data) {
  if (data?.version !== 1 || !Number.isFinite(data.updatedAt) || data.updatedAt < 0 || !Array.isArray(data.calendar) || !Array.isArray(data.details)) throw new LibraryError("放送缓存无法读取，可点击刷新重新获取");
  const seen = new Set(), details = new Set();
  for (const row of data.calendar) {
    const key = `${row?.id}:${row?.weekday}`;
    if (!validId(row?.id) || !Number.isInteger(row.weekday) || row.weekday < 1 || row.weekday > 7 || seen.has(key)) throw new LibraryError("放送缓存格式异常");
    seen.add(key);
  }
  for (const row of data.details) {
    if (!validId(row?.id) || details.has(row.id) || !Number.isFinite(row.updatedAt) || row.updatedAt < 0 || [row.time, row.channel, row.platform].some(v => typeof v !== "string" || v.length > 500)) throw new LibraryError("放送资料缓存格式异常");
    details.add(row.id);
  }
  return data;
}
function week(entries, cache, now = Date.now()) {
  const tracked = watching(entries), byId = new Map(tracked.map(n => [n.fm.bgm_id, n]));
  const matched = new Set();
  const today = new Date(now + 8 * 3600000), weekday = today.getUTCDay() || 7;
  const monday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - weekday + 1);
  const days = WEEKDAYS.map((name, i) => ({ weekday: i + 1, name, date: new Date(monday + i * 86400000).toISOString().slice(0, 10), today: i + 1 === weekday, rows: [] }));
  for (const item of cache.calendar) {
    const note = byId.get(item.id);
    if (!note) continue;
    matched.add(item.id);
    days[item.weekday - 1].rows.push({ note });
  }
  for (const day of days) day.rows.sort((a, b) =>
    String(a.note.fm.title || "").localeCompare(String(b.note.fm.title || ""), "zh-CN", { numeric: true }) || a.note.fm.bgm_id - b.note.fm.bgm_id);
  return { days, tracked: tracked.length, scheduled: matched.size, unlisted: tracked.filter(n => !matched.has(n.fm.bgm_id)) };
}

class BroadcastService {
  constructor(file, send, { now = Date.now, io, onChange = () => {}, log = () => {} } = {}) {
    Object.assign(this, { file, send, now, onChange, log });
    this.data = empty(); this.error = ""; this.loading = false; this.lastAttempt = null; this.disposed = false;
    this.io = io || { read: () => fs.readFile(file, "utf8"), write: async text => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temp = `${file}.${crypto.randomUUID()}.tmp`;
      try { await fs.writeFile(temp, text, { flag: "wx" }); await fs.rename(temp, file); }
      finally { await fs.unlink(temp).catch(() => {}); }
    } };
  }
  async load() {
    try { this.data = validateCache(JSON.parse(await this.io.read())); }
    catch (e) { if (e.code !== "ENOENT") this.error = "放送缓存无法读取，可点击刷新重新获取"; }
  }
  dispose() { this.disposed = true; }
  changed() { if (!this.disposed) this.onChange(); }
  async request(route) {
    const res = await this.send({ url: `https://api.bgm.tv${route}`, method: "GET", headers: { "User-Agent": "AnimeStream/1.7.1 (Obsidian Desktop)" } });
    if (res.status < 200 || res.status >= 300) throw new LibraryError(`放送资料返回 HTTP ${res.status}`);
    try { return JSON.parse(res.text); } catch { throw new LibraryError("放送资料不是有效 JSON"); }
  }
  refresh(entries, { force = false } = {}) {
    if (this.disposed) return Promise.resolve();
    if (this.inFlight) return this.inFlight;
    const ids = new Set(watching(entries).map(n => n.fm.bgm_id)), now = this.now();
    if (!ids.size || !force && this.lastAttempt !== null && now - this.lastAttempt < RETRY_DELAY) return Promise.resolve();
    const calendarDue = force || !this.data.updatedAt || now - this.data.updatedAt >= CALENDAR_TTL;
    if (!calendarDue) return Promise.resolve();
    this.lastAttempt = now; this.loading = true; this.changed();
    this.inFlight = this.update().finally(() => { this.loading = false; this.inFlight = null; this.changed(); });
    return this.inFlight;
  }
  async update() {
    try {
      // Keep cache v1 readable by older releases, but stop fetching unused subject infoboxes.
      const calendar = normalizeCalendar(await this.request("/calendar"));
      if (this.disposed) return;
      const data = { version: 1, updatedAt: this.now(), calendar, details: [] };
      await this.io.write(JSON.stringify(data));
      if (this.disposed) return;
      this.data = data;
      this.error = "";
    } catch (e) {
      if (this.disposed) return;
      this.error = e instanceof LibraryError ? e.message : "放送表更新失败，请检查网络或缓存访问权限后重试";
      this.log("broadcast.failed", { code: e.diagnosticCode || "BROADCAST_REFRESH" });
    }
  }
}

module.exports = { BroadcastService, normalizeCalendar, validateCache, watching, week, WEEKDAYS, CALENDAR_TTL, RETRY_DELAY };
