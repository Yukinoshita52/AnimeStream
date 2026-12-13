"use strict";
const M = require("./download-model"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  crypto = require("node:crypto");
const MINUTE = 60000,
  WEEK = 7 * 24 * 60,
  DAY = 24 * 60 * MINUTE,
  OFFSET = 8 * 60 * MINUTE;
const median = values => {
  const a = values.slice().sort((a, b) => a - b),
    mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
};
const modulo = (a, n) => ((a % n) + n) % n;
function minuteOfWeek(time) {
  const d = new Date(time + OFFSET);
  return modulo(d.getUTCDay() + 6, 7) * 1440 + d.getUTCHours() * 60 + d.getUTCMinutes();
}
function models(data, now = Date.now()) {
  const result = [];
  for (const work of Object.values(data.works).filter(w => w.rules.enabled)) {
    const items = Object.values(data.resources).filter(r => r.workId === work.id && M.matchesFilters(r, work.rules)),
      groups = [...new Set(items.filter(r => work.rules.group || r.fromRss).map(r => r.group))];
    for (const group of groups) {
      const episodes = new Map();
      for (const r of items.filter(r => r.group === group)) {
        const episode = Number(r.episode),
          time = Date.parse(r.publishedAt);
        if (
          !Number.isInteger(episode) ||
          episode < 1 ||
          String(r.revision || "1") !== "1" ||
          !Number.isFinite(time) ||
          time > now + 5 * MINUTE ||
          /合集|全集|\bbatch\b|\bcomplete\b/i.test(r.title)
        )
          continue;
        if (!episodes.has(episode) || time < episodes.get(episode)) episodes.set(episode, time);
      }
      const points = [...episodes].sort((a, b) => a[0] - b[0]).slice(-8);
      if (points.length < 2) continue;
      const last = points.at(-1);
      if (now - last[1] > 21 * DAY) continue;
      const intervals = points.slice(1).map((p, i) => (p[1] - points[i][1]) / (p[0] - points[i][0]));
      if (intervals.some(v => v < 5 * DAY || v > 9 * DAY)) continue;
      const anchor = minuteOfWeek(last[1]),
        phases = points.map(p => modulo(minuteOfWeek(p[1]) - anchor + WEEK / 2, WEEK) - WEEK / 2),
        center = median(phases),
        spread = Math.max(...phases.map(v => Math.abs(v - center)));
      if (spread > 120) continue;
      const phase = modulo(anchor + center, WEEK),
        lastPhase = minuteOfWeek(last[1]),
        lastBase =
          last[1] - new Date(last[1] + OFFSET).getUTCSeconds() * 1000 - new Date(last[1] + OFFSET).getUTCMilliseconds();
      const expected = lastBase + (WEEK + modulo(phase - lastPhase + WEEK / 2, WEEK) - WEEK / 2) * MINUTE;
      const high = points.length >= 3,
        early = (15 + Math.min(90, spread)) * MINUTE,
        late = (90 + Math.min(90, spread)) * MINUTE;
      result.push({
        workId: work.id,
        group,
        samples: points.length,
        confidence: high ? "high" : "low",
        expectedAt: expected,
        start: expected - early,
        end: expected + late,
        lateEnd: expected + 6 * 60 * MINUTE,
        intervalMs: (high ? 1 : 5) * MINUTE,
        phase,
        episode: last[0] + 1
      });
    }
  }
  return result;
}
function plan(data, now = Date.now(), { ordinaryMinutes = 30, smart = true } = {}) {
  const ordinary = Math.max(1, Math.min(120, Number(ordinaryMinutes) || 30)) * MINUTE,
    list = smart ? models(data, now) : [];
  let intervalMs = ordinary,
    mode = list.length ? "normal" : "learning",
    nextTransition = Infinity,
    active = [];
  for (const m of list) {
    if (now < m.start) nextTransition = Math.min(nextTransition, m.start);
    else if (now <= m.end) {
      intervalMs = Math.min(intervalMs, m.intervalMs);
      mode = "watch";
      active.push(m);
      nextTransition = Math.min(nextTransition, m.end + 1);
    } else if (now <= m.lateEnd) {
      intervalMs = Math.min(intervalMs, 5 * MINUTE);
      if (mode !== "watch") mode = "late";
      active.push(m);
      nextTransition = Math.min(nextTransition, m.lateEnd + 1);
    }
  }
  return { intervalMs, mode, models: list, active, nextTransition };
}
class PollCache {
  constructor(file) {
    this.file = file;
    this.data = { version: 1 };
    this.pending = Promise.resolve();
  }
  async load() {
    try {
      const data = JSON.parse(await fs.readFile(this.file, "utf8"));
      if (
        data?.version !== 1 ||
        ["lastAttemptAt", "lastSuccessAt", "retryUntil", "lastSweepAt", "failures"].some(
          k => data[k] != null && (!Number.isFinite(data[k]) || data[k] < 0)
        ) ||
        (data.sourceHash != null && !/^[a-f0-9]{64}$/.test(data.sourceHash)) ||
        (data.itemIds != null &&
          (!Array.isArray(data.itemIds) ||
            data.itemIds.length > 2000 ||
            data.itemIds.some(id => !/^[a-f0-9]{40}$/.test(id))))
      )
        throw new Error("CACHE_INVALID");
      this.data = data;
    } catch {}
    return this.data;
  }
  reset(sourceHash) {
    if (this.data.sourceHash !== sourceHash) this.data = { version: 1, sourceHash };
  }
  save() {
    const snapshot = JSON.stringify(this.data);
    const run = this.pending.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = this.file + "." + crypto.randomUUID() + ".tmp";
      await fs.writeFile(tmp, snapshot, { flag: "wx" });
      try {
        await fs.rename(tmp, this.file);
      } catch (error) {
        await fs.unlink(tmp).catch(() => {});
        throw error;
      }
    });
    this.pending = run.catch(() => {});
    return run;
  }
}
function retryDelay(value, failures, now = Date.now()) {
  const seconds = Number(value),
    server = value ? (Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now) : 0;
  return Math.max(
    60000,
    Math.min(30 * MINUTE, 60000 * 2 ** Math.min(5, Math.max(0, failures - 1))),
    Number.isFinite(server) ? Math.max(0, server) : 0
  );
}
module.exports = { MINUTE, DAY, models, plan, PollCache, retryDelay };
