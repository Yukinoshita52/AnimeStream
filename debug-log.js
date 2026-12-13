"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

const FILE = /^debug-\d{4}-\d{2}-\d{2}(?:-\d+)?\.jsonl$/;
const KEYS = new Set(["sessionId", "requestId", "method", "host", "path", "status", "attempt", "phase", "code", "durationMs",
  "queueMs", "headersMs", "bytes", "timeoutMs", "active", "pending", "operation", "subjectId", "episodeId", "version", "reason", "requests"]);
const TEXT = {
  sessionId: /^[a-f0-9-]{36}$/,
  method: /^(GET|HEAD|POST|PUT|PATCH|DELETE)$/,
  host: /^(api\.bgm\.tv|next\.bgm\.tv|bgm\.tv)$/,
  path: /^\/[A-Za-z0-9_./{}-]*$/,
  phase: /^(connect|body|complete|dispatch)$/,
  code: /^[A-Z][A-Z0-9_]{1,60}$/,
  operation: /^(run|identity|activity|immediate_action|sync_item|subject_detail|subject_info)$/,
  version: /^(\d+\.\d+\.\d+|development)$/,
  reason: /^(forced_timeout_test|HTTP_\d{3}|[A-Z][A-Z0-9_]{1,60})$/
};

function safeFields(fields = {}) {
  const result = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!KEYS.has(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) result[key] = value;
    else if (typeof value === "string" && TEXT[key]) {
      // Fixed diagnostic labels and route templates only; never arbitrary error text.
      const cleaned = value.replace(/[\r\n\t]/g, " ").slice(0, 180);
      if (TEXT[key].test(cleaned) && !/Bearer|token|cookie|password|secret|https?:/i.test(cleaned)) result[key] = cleaned;
    }
  }
  return result;
}

class DebugLog {
  constructor(folder, enabled = () => false, { maxBytes = 1024 * 1024, maxFiles = 7, now = () => new Date() } = {}) {
    Object.assign(this, { folder, enabled, maxBytes, maxFiles, now });
    this.pending = Promise.resolve(); this.lastError = "";
  }
  enqueue(work) {
    const task = this.pending.then(work);
    this.pending = task.catch(() => { this.lastError = "日志文件访问失败，请检查目录权限"; });
    return task;
  }
  record(event, fields) {
    if (!this.enabled()) return Promise.resolve();
    if (!/^[a-z][a-z0-9_.-]{0,60}$/.test(event)) return Promise.resolve();
    const date = this.now();
    const row = JSON.stringify({ time: date.toISOString(), event, ...safeFields(fields) }) + "\n";
    return this.enqueue(async () => {
      await this.ensureFolder();
      const day = date.toISOString().slice(0, 10);
      let number = 0, target;
      while (true) {
        target = path.join(this.folder, `debug-${day}${number ? `-${number}` : ""}.jsonl`);
        let size = 0;
        try { const stat = await fs.lstat(target); if (stat.isSymbolicLink()) throw new Error("symlink"); size = stat.size; }
        catch (e) { if (e.code !== "ENOENT") throw e; }
        if (size + Buffer.byteLength(row) <= this.maxBytes) break;
        number++;
      }
      await fs.appendFile(target, row, "utf8");
      const files = await this.files();
      const excess = files.filter(item => item.name !== path.basename(target))
        .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name)).slice(0, Math.max(0, files.length - this.maxFiles));
      for (const item of excess) await fs.unlink(path.join(this.folder, item.name));
      this.lastError = "";
    }).catch(() => {});
  }
  async ensureFolder() {
    await fs.mkdir(this.folder, { recursive: true });
    if ((await fs.lstat(this.folder)).isSymbolicLink()) throw new Error("symlink");
  }
  async files() {
    let entries;
    try { if ((await fs.lstat(this.folder)).isSymbolicLink()) throw new Error("symlink"); entries = await fs.readdir(this.folder, { withFileTypes: true }); }
    catch (e) { if (e.code === "ENOENT") return []; throw e; }
    const files = [];
    for (const entry of entries) if (entry.isFile() && FILE.test(entry.name)) {
      const info = await fs.lstat(path.join(this.folder, entry.name));
      if (info.isFile() && !info.isSymbolicLink()) files.push({ name: entry.name, size: info.size, mtimeMs: info.mtimeMs });
    }
    return files;
  }
  async summary() { await this.pending; const files = await this.files(); return { count: files.length, bytes: files.reduce((n, f) => n + f.size, 0), error: this.lastError }; }
  clear() {
    return this.enqueue(async () => {
      const files = await this.files();
      for (const file of files) await fs.unlink(path.join(this.folder, file.name));
      this.lastError = "";
      return files.length;
    });
  }
  flush() { return this.pending; }
}

module.exports = { DebugLog, safeFields };
