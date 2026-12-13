"use strict";

const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { LibraryError } = require("./core");
const clone = value => JSON.parse(JSON.stringify(value));

function validate(data) {
  if (data?.version !== 1 || !Array.isArray(data.entries)) throw new LibraryError("媒体库数据格式不正确，已保留原文件");
  const ids = new Set();
  for (const entry of data.entries) {
    if (!entry?.fm || !Number.isSafeInteger(entry.fm.bgm_id) || entry.fm.bgm_id <= 0 || ids.has(entry.fm.bgm_id)) {
      throw new LibraryError("媒体库数据含无效或重复条目，已停止覆盖");
    }
    if (entry.notePath != null && (typeof entry.notePath !== "string" || !entry.notePath.endsWith(".md") ||
      /[\\:\x00-\x1f]/.test(entry.notePath) || entry.notePath.split("/").some(part => ["", ".", ".."].includes(part)))) {
      throw new LibraryError("感想笔记路径不正确，已停止覆盖");
    }
    ids.add(entry.fm.bgm_id);
  }
  return data;
}

class AtomicJsonFile {
  constructor(file) { this.file = file; }
  async read() {
    try {
      const stat = await fs.lstat(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32 * 1024 * 1024) throw new LibraryError("媒体库数据文件无法安全读取");
      return await fs.readFile(this.file, "utf8");
    } catch (e) { if (e.code === "ENOENT") return null; throw e; }
  }
  async write(text, expected) {
    if (await this.read() !== expected) throw new LibraryError("媒体库数据已在外部修改，请刷新或重载后重试");
    const temp = this.file + "." + randomUUID() + ".tmp";
    try {
      await fs.writeFile(temp, text, { flag: "wx" });
      if (await this.read() !== expected) throw new LibraryError("媒体库数据已在外部修改，已停止覆盖");
      await fs.rename(temp, this.file);
    } finally { await fs.unlink(temp).catch(e => { if (e.code !== "ENOENT") throw e; }); }
  }
}

class LibraryStore {
  constructor(file, { io = new AtomicJsonFile(file) } = {}) {
    Object.assign(this, { file, io });
    this.data = { version: 1, entries: [] }; this.raw = null; this.pending = Promise.resolve();
  }
  parse(text) {
    try { return validate(JSON.parse(text)); }
    catch (e) { throw e instanceof LibraryError ? e : new LibraryError("媒体库数据无法解析，已保留原文件；请从本地 Git 或备份恢复"); }
  }
  async load() {
    this.raw = await this.io.read();
    if (this.raw === null) return false;
    this.data = this.parse(this.raw); return true;
  }
  refresh() {
    const task = this.pending.then(async () => {
      const raw = await this.io.read();
      if (raw === this.raw) return;
      if (raw === null) throw new LibraryError("媒体库数据文件已移走，请恢复后重载插件");
      const data = this.parse(raw); this.data = data; this.raw = raw;
    });
    this.pending = task.catch(() => {}); return task;
  }
  list() { return clone(this.data.entries); }
  get(id) {
    const entry = this.data.entries.find(entry => entry.fm.bgm_id === id);
    if (!entry) throw new LibraryError("未找到收藏条目，请先刷新媒体库");
    return clone(entry);
  }
  mutate(change) {
    const task = this.pending.then(async () => {
      if (await this.io.read() !== this.raw) throw new LibraryError("媒体库数据已在外部修改，请刷新后重试");
      const next = clone(this.data), result = change(next);
      validate(next);
      const text = JSON.stringify(next, null, 2) + "\n";
      if (text !== this.raw) await this.io.write(text, this.raw);
      this.data = next; this.raw = text;
      return result === undefined ? undefined : clone(result);
    });
    this.pending = task.catch(() => {}); return task;
  }
  replace(entries, migration) {
    return this.mutate(data => { data.entries = clone(entries); if (migration) data.migration = clone(migration); });
  }
  add(fm) {
    return this.mutate(data => {
      if (data.entries.some(entry => entry.fm.bgm_id === fm.bgm_id)) throw new LibraryError("该收藏已存在，请刷新后重试");
      const entry = { fm: clone(fm), notePath: null }; data.entries.push(entry); return entry;
    });
  }
  update(id, change) {
    return this.mutate(data => {
      const entry = data.entries.find(entry => entry.fm.bgm_id === id);
      if (!entry) throw new LibraryError("收藏已变化，请刷新后重试");
      change(entry.fm, entry); return entry;
    });
  }
}

module.exports = { LibraryStore, AtomicJsonFile, validate };
