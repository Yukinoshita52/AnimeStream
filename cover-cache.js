"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const LEGACY_FILE = /^([a-f0-9]{64})\.(jpg|png|gif|webp)$/;
const NAMED_FILE = /^([^<>:"/\\|?*\x00-\x1f]+) \[([1-9]\d*)\]--([a-f0-9]{16})\.(jpg|png|gif|webp)$/u;
const isCoverFile = name => LEGACY_FILE.test(name) || NAMED_FILE.test(name);
const TEMP = /^[a-f0-9]{64}\.[a-f0-9-]{36}\.tmp$/;
const EXTENSIONS = ["jpg", "png", "gif", "webp"];
const MAX_IMAGE = 4 * 1024 * 1024;

function coverName(key, info, ext) {
  if (!Number.isSafeInteger(info?.bgm_id) || info.bgm_id <= 0) return `${key}.${ext}`;
  let title = String(info.title || info.original_title || "未命名作品").normalize("NFC")
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  title = [...title].slice(0, 70).join("").replace(/[. ]+$/g, "") || "未命名作品";
  return `${title} [${info.bgm_id}]--${key.slice(0, 16)}.${ext}`;
}

function coverUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
      url.hostname !== "lain.bgm.tv" || !/^\/(?:r\/400\/)?pic\/cover\//.test(url.pathname) || url.search || url.hash) return null;
    return url.href;
  } catch { return null; }
}
// 列表与卡片只显示几十到两百像素宽，改用图床的 400px 缩略图，避免解码 500 万像素的原图；详情大图仍用原图。
function thumbnailUrl(value) {
  const url = coverUrl(value), match = url && /^https:\/\/lain\.bgm\.tv\/pic\/cover\/[lcm]\/(.+)$/.exec(url);
  return match ? `https://lain.bgm.tv/r/400/pic/cover/l/${match[1]}` : null;
}

function imageType(data) {
  if (data.length < 16 || data.length > MAX_IMAGE) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff && data.subarray(-2).equals(Buffer.from([0xff, 0xd9]))) return "jpg";
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    data.subarray(-12).equals(Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]))) return "png";
  if (/^GIF8[79]a$/.test(data.subarray(0, 6).toString("ascii")) && data.at(-1) === 0x3b) return "gif";
  if (data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP" && data.readUInt32LE(4) + 8 === data.length) return "webp";
  return null;
}

class CoverCache {
  constructor(folder, request, { enabled = () => true, log = () => {}, now = Date.now,
    maxFiles = 1500, maxBytes = 256 * 1024 * 1024, concurrent = 2, cooldownMs = 60000,
    rename = (from, to) => fs.rename(from, to) } = {}) {
    Object.assign(this, { folder, request, enabled, log, now, maxFiles, maxBytes, concurrent, cooldownMs, rename });
    this.inflight = new Map(); this.failures = new Map(); this.queue = [];
    this.active = 0; this.generation = 0; this.disposed = false; this.mutations = Promise.resolve();
  }
  record(event, fields = {}) { try { void this.log(event, fields); } catch {} }
  mutate(work) {
    const job = this.mutations.then(work);
    this.mutations = job.catch(() => {});
    return job;
  }
  async ensureFolder() {
    // The cache parent and leaf must both be ordinary directories.
    for (const dir of [path.dirname(this.folder), this.folder]) {
      try { await fs.mkdir(dir); } catch (e) { if (e.code !== "EEXIST") throw e; }
      const stat = await fs.lstat(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("CACHE_PATH");
    }
  }
  async files() {
    for (const dir of [path.dirname(this.folder), this.folder]) {
      try { const stat = await fs.lstat(dir); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("CACHE_PATH"); }
      catch (e) { if (e.code === "ENOENT") return []; throw e; }
    }
    const entries = await fs.readdir(this.folder, { withFileTypes: true }), files = [];
    for (const entry of entries) if (entry.isFile() && (isCoverFile(entry.name) || TEMP.test(entry.name))) {
      try {
        const stat = await fs.lstat(path.join(this.folder, entry.name));
        if (stat.isFile() && !stat.isSymbolicLink()) files.push({ name: entry.name, bytes: stat.size, time: stat.mtimeMs });
      } catch (e) { if (e.code !== "ENOENT") throw e; }
    }
    return files;
  }
  async relabel(file, key, info, generation) {
    if (this.disposed || generation !== this.generation || !this.enabled()) return null;
    const old = NAMED_FILE.exec(path.basename(file));
    // Shared image URLs keep one stable owner, so two visible cards don't rename it back and forth.
    if (old && old[2] !== String(info?.bgm_id)) return file;
    const target = path.join(this.folder, coverName(key, info, path.extname(file).slice(1)));
    if (target === file) return file;
    await this.ensureFolder();
    try {
      await fs.lstat(target);
      this.record("cover.failed", { code: "NAME_CONFLICT" });
      return file; // Never overwrite an existing destination during a rename.
    } catch (e) { if (e.code !== "ENOENT") throw e; }
    await this.rename(file, target);
    this.record("cover.renamed");
    return target;
  }
  async cached(key, info, generation = this.generation) {
    await this.ensureFolder();
    const names = EXTENSIONS.map(ext => `${key}.${ext}`);
    for (const name of await fs.readdir(this.folder)) {
      const match = NAMED_FILE.exec(name);
      if (match && match[3] === key.slice(0, 16)) names.push(name);
    }
    for (const name of names) {
      const file = path.join(this.folder, name), ext = path.extname(name).slice(1);
      try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("CACHE_PATH");
        if (stat.size <= MAX_IMAGE && imageType(await fs.readFile(file)) === ext) {
          return info ? this.mutate(() => this.relabel(file, key, info, generation)) : file;
        }
        this.record("cover.invalid", { code: "INVALID_IMAGE" });
        await this.mutate(() => fs.unlink(file).catch(e => { if (e.code !== "ENOENT") throw e; }));
      } catch (e) { if (e.code !== "ENOENT") throw e; }
    }
    return null;
  }
  get(value, info) {
    const url = coverUrl(value);
    if (!url || this.disposed || !this.enabled()) return Promise.resolve(null);
    const existing = this.inflight.get(url);
    if (existing) return existing;
    const generation = this.generation, key = createHash("sha256").update(url).digest("hex");
    const job = (async () => {
      const cached = await this.cached(key, info, generation);
      if (generation !== this.generation || this.disposed || !this.enabled()) return null;
      if (cached) { this.record("cover.hit"); return cached; }
      if ((this.failures.get(url) || 0) > this.now()) return null;
      return this.schedule(() => this.download(url, key, generation, info), generation);
    })().catch(() => {
      this.record("cover.failed", { code: "CACHE_IO" }); return null;
    }).finally(() => { if (this.inflight.get(url) === job) this.inflight.delete(url); });
    this.inflight.set(url, job);
    return job;
  }
  schedule(work, generation) {
    return new Promise(resolve => { this.queue.push({ work, generation, resolve }); this.drain(); });
  }
  drain() {
    while (this.active < this.concurrent && this.queue.length) {
      const item = this.queue.shift();
      if (this.disposed || item.generation !== this.generation || !this.enabled()) { item.resolve(null); continue; }
      this.active++;
      Promise.resolve().then(item.work).then(item.resolve, () => item.resolve(null)).finally(() => { this.active--; this.drain(); });
    }
  }
  async download(url, key, generation, info) {
    this.record("cover.start");
    try {
      // CDN requests contain no account credentials, cookies or referrer.
      const response = await this.request({ url, method: "GET", headers: { Accept: "image/jpeg,image/png,image/webp,image/gif" },
        timeout: 20000, maxBytes: MAX_IMAGE, responseType: "base64" });
      if (response.failure) throw Object.assign(new Error(), { diagnosticCode: response.failure.code, metrics: response.failure });
      if (response.status !== 200) throw Object.assign(new Error(), { diagnosticCode: `HTTP_${response.status}` });
      const mime = String(response.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase();
      if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mime) ||
        typeof response.base64 !== "string" || response.base64.length > Math.ceil(MAX_IMAGE / 3) * 4) throw new Error("INVALID_IMAGE");
      const bytes = Buffer.from(response.base64, "base64"), ext = imageType(bytes);
      if (!ext || mime !== { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" }[ext]) throw new Error("INVALID_IMAGE");
      return await this.mutate(async () => {
        if (this.disposed || generation !== this.generation || !this.enabled()) return null;
        await this.ensureFolder();
        const temp = path.join(this.folder, `${key}.${randomUUID()}.tmp`), target = path.join(this.folder, coverName(key, info, ext));
        try {
          await fs.writeFile(temp, bytes, { flag: "wx" });
          if (this.disposed || generation !== this.generation || !this.enabled()) return null;
          await fs.rename(temp, target);
          if (this.disposed || generation !== this.generation || !this.enabled()) { await fs.unlink(target); return null; }
          await this.prune(target);
        } finally { await fs.unlink(temp).catch(e => { if (e.code !== "ENOENT") throw e; }); }
        this.failures.delete(url);
        this.record("cover.saved", { bytes: bytes.length, ...response.metrics });
        return target;
      });
    } catch (e) {
      if (this.disposed || generation !== this.generation) return null;
      this.failures.set(url, this.now() + this.cooldownMs);
      if (this.failures.size > 1500) this.failures.delete(this.failures.keys().next().value);
      this.record("cover.failed", { ...e.metrics, code: e.diagnosticCode || (e.message === "INVALID_IMAGE" ? "INVALID_IMAGE" : "CACHE_IO") });
      return null;
    }
  }
  async prune(keep) {
    const files = await this.files();
    let bytes = files.reduce((n, f) => n + f.bytes, 0), count = files.length;
    for (const file of files.sort((a, b) => Number(TEMP.test(b.name)) - Number(TEMP.test(a.name)) || a.time - b.time)) {
      if (!TEMP.test(file.name) && count <= this.maxFiles && bytes <= this.maxBytes) break;
      if (path.join(this.folder, file.name) === keep) continue;
      await fs.unlink(path.join(this.folder, file.name)); count--; bytes -= file.bytes;
    }
  }
  async summary() {
    await this.mutations;
    const files = (await this.files()).filter(f => isCoverFile(f.name));
    return { count: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0), active: this.active, pending: this.queue.length };
  }
  async renameKnown(entries) {
    const before = (await this.files()).filter(f => isCoverFile(f.name)), generation = this.generation;
    let failed = 0;
    for (const entry of entries) {
      if (this.disposed || generation !== this.generation || !this.enabled()) break;
      const info = entry.fm || entry, url = coverUrl(info.cover);
      if (!url || !Number.isSafeInteger(info.bgm_id) || info.bgm_id <= 0) continue;
      const key = createHash("sha256").update(url).digest("hex");
      const needsRename = before.some(f => {
        if (LEGACY_FILE.exec(f.name)?.[1] === key) return true;
        const named = NAMED_FILE.exec(f.name);
        return named?.[3] === key.slice(0, 16) && named[2] === String(info.bgm_id) &&
          f.name !== coverName(key, info, named[4]);
      });
      if (!needsRename) continue;
      try { await this.cached(key, info, generation); }
      catch { failed++; this.record("cover.failed", { code: "CACHE_RENAME" }); }
    }
    const names = new Set((await this.files()).filter(f => isCoverFile(f.name)).map(f => f.name));
    return { renamed: before.filter(f => !names.has(f.name)).length, unmatched: [...names].filter(n => LEGACY_FILE.test(n)).length, failed };
  }
  invalidate() {
    this.generation++; this.inflight.clear(); this.failures.clear();
    for (const item of this.queue.splice(0)) item.resolve(null);
  }
  clear() {
    this.invalidate();
    return this.mutate(async () => {
      const files = await this.files();
      for (const file of files) await fs.unlink(path.join(this.folder, file.name));
      this.record("cover.cleared"); return files.length;
    });
  }
  dispose() { this.disposed = true; this.invalidate(); }
}

module.exports = { CoverCache, coverUrl, thumbnailUrl, imageType, coverName };
