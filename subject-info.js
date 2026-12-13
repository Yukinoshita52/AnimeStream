"use strict";

const { AtomicJsonFile } = require("./library-store");

const MAX_ITEMS = 800, FRESH_MS = 6 * 60 * 60 * 1000, MAX_SUMMARY = 2000;
// 各类型在详情页“资料”里展示的 infobox 字段，按顺序取存在的项。
const FIELDS = {
  1: ["作者", "作画", "出版社", "连载杂志", "发售日"],
  2: ["放送开始", "放送星期", "原作", "导演", "系列构成", "人物设定", "音乐", "动画制作"],
  3: ["艺术家", "作曲", "作词", "编曲", "发售日期", "厂牌"],
  4: ["平台", "游戏类型", "开发", "发行", "发行日期"],
  6: ["导演", "编剧", "主演", "国家/地区", "首播"]
};

function text(value) {
  const parts = Array.isArray(value) ? value.map(item => item?.v ?? item) : [value];
  return parts.map(part => String(part ?? "").trim()).filter(Boolean).join("、").slice(0, 200);
}

function pick(subject) {
  const box = new Map((Array.isArray(subject?.infobox) ? subject.infobox : []).map(item => [String(item?.key ?? ""), text(item?.value)]));
  const count = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;
  return {
    name_cn: String(subject?.name_cn || "").trim().slice(0, 300),
    summary: String(subject?.summary || "").trim().slice(0, MAX_SUMMARY),
    score: count(subject?.rating?.score), rank: count(subject?.rating?.rank), votes: count(subject?.rating?.total),
    tags: (Array.isArray(subject?.tags) ? subject.tags : []).map(tag => String(tag?.name || "").trim()).filter(Boolean).slice(0, 12),
    infobox: (FIELDS[subject?.type] || []).filter(key => box.get(key)).map(key => [key, box.get(key)])
  };
}

function validItem(item) {
  return item && Number.isFinite(item.at) && typeof item.summary === "string" && (item.name_cn === undefined || typeof item.name_cn === "string") &&
    ["score", "rank", "votes"].every(key => Number.isFinite(item[key])) &&
    Array.isArray(item.tags) && item.tags.every(tag => typeof tag === "string") && Array.isArray(item.infobox) &&
    item.infobox.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(value => typeof value === "string"));
}

class SubjectInfo {
  constructor(file, { io = new AtomicJsonFile(file), now = Date.now } = {}) {
    Object.assign(this, { io, now });
    this.items = {}; this.raw = null; this.loaded = null; this.readOnly = false;
    this.inflight = new Map(); this.writes = Promise.resolve();
  }
  // 读取失败时允许下次重试；只有内容无法解析时才转为只读，避免覆盖原文件。
  load() {
    return this.loaded ||= (async () => {
      this.raw = await this.io.read();
      if (this.raw === null) return;
      const items = this.parse(this.raw);
      if (items) for (const [id, item] of Object.entries(items)) this.items[id] ||= item;
      else this.readOnly = true;
    })().catch(error => { this.loaded = null; throw error; });
  }
  parse(raw) {
    try {
      const data = JSON.parse(raw);
      if (data?.version !== 1 || !data.items || typeof data.items !== "object") return null;
      return Object.fromEntries(Object.entries(data.items).filter(([, item]) => validItem(item)));
    } catch { return null; }
  }
  cached(id) { return this.items[id] || null; }
  fresh(item) { return !!item && this.now() - item.at < FRESH_MS; }
  // 同一条目同时只发一次请求；损坏的缓存文件只在内存里替换，不覆盖原文件。
  fetch(id, client) {
    const key = String(id);
    if (this.inflight.has(key)) return this.inflight.get(key);
    const task = (async () => {
      await this.load();
      const item = { ...pick(await client.request(`/subjects/${encodeURIComponent(key)}`)), at: this.now() };
      this.items[key] = item;
      await this.persist();
      return item;
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }
  persist() {
    if (this.readOnly) return Promise.resolve();
    const write = async () => {
      const keep = Object.entries(this.items).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_ITEMS);
      this.items = Object.fromEntries(keep);
      const text = JSON.stringify({ version: 1, items: this.items }) + "\n";
      await this.io.write(text, this.raw);
      this.raw = text;
    };
    // 文件被另一处改过时，读回最新内容合并（同一条目保留较新的一份）后再写一次。
    const task = this.writes.then(write).catch(async () => {
      const raw = await this.io.read(), items = raw === null ? {} : this.parse(raw);
      if (!items) { this.readOnly = true; return; }
      for (const [id, item] of Object.entries(items)) if (!this.items[id] || this.items[id].at < item.at) this.items[id] = item;
      this.raw = raw;
      await write();
    });
    this.writes = task.catch(() => {});
    return task.catch(() => {});
  }
}

module.exports = { SubjectInfo, pick, FIELDS };
