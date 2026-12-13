"use strict";

const { AtomicJsonFile } = require("./library-store");
const { LibraryError } = require("./core");
const Details = require("./activity-detail");
const { parseTime } = require("./history-time");
const { isDeepStrictEqual } = require("node:util");
const clone = v => JSON.parse(JSON.stringify(v));
const positiveID = n => Number.isSafeInteger(n) && n > 0;
const keyFor = (uid, subjectId, eventId) => `${uid}:${subjectId}:${eventId}`;
const fail = message => { throw new LibraryError(message); };
const iso = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}T/.test(s) && Number.isFinite(Date.parse(s));
const validEvidence = value => typeof value === "string" && value.length <= 2000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);

function snapshot(event, subjectId) {
  const detail = Details.normalize(event?.detail), subject = detail?.subjects.find(s => s.id === subjectId);
  if (!positiveID(event?.id) || !Number.isSafeInteger(event.createdAt) || event.createdAt < 0 || event.createdAt > 253402250399 ||
    ![3, 4].includes(event.cat) || !subject) fail("无法定位这条作品活动，请刷新活动后重试");
  // A batch capsule is edited per work, never as a single destructive remote operation.
  const count = Math.max(detail.subjectCount || 0, detail.subjects.length);
  return { id: event.id, createdAt: event.createdAt, cat: event.cat,
    detail: { ...detail, subjects: [subject], ...(count > 1 ? { subjectCount: count } : {}) } };
}

function validate(data) {
  if (data?.version !== 1 || !data.edits || typeof data.edits !== "object" || Array.isArray(data.edits)) fail("活动修正数据格式不正确，已保留原文件");
  for (const [key, p] of Object.entries(data.edits)) {
    if (!positiveID(p?.uid) || !positiveID(p.subjectId) || !positiveID(p.eventId) || key !== keyFor(p.uid, p.subjectId, p.eventId) ||
      !positiveID(p.revision) || !iso(p.updatedAt) || p.deletedAt !== null && !iso(p.deletedAt)) fail("活动修正含无效记录，已停止覆盖");
    if (p.time !== null) {
      const time = parseTime(p.time?.value, p.time?.offset);
      if (!time || !isDeepStrictEqual(time, p.time)) fail("活动修正的时间格式不正确，已停止覆盖");
    }
    if (Object.hasOwn(p, "timeEvidence") && !validEvidence(p.timeEvidence)) fail("时间依据必须是至多 2000 字的文本，已停止覆盖");
    const source = snapshot(p.snapshot, p.subjectId);
    if (source.id !== p.eventId || !isDeepStrictEqual(source, p.snapshot)) fail("活动修正的来源快照不正确，已停止覆盖");
  }
  return data;
}

class HistoryStore {
  constructor(file, { io = new AtomicJsonFile(file), required = false, now = () => new Date().toISOString() } = {}) {
    Object.assign(this, { file, io, required, now });
    this.data = { version: 1, edits: {} }; this.raw = null; this.pending = Promise.resolve(); this.loaded = false;
  }
  parse(raw) {
    try { return validate(JSON.parse(raw)); }
    catch (e) { throw e instanceof LibraryError ? e : new LibraryError("活动修正数据无法解析，已保留原文件，请从本地 Git 或备份恢复"); }
  }
  async load() {
    const raw = await this.io.read();
    if (raw === null && this.required) fail("活动修正文件缺失，请恢复 AnimeStream/history-edits.json 后重载插件");
    if (raw !== null) this.required = true;
    const data = raw === null ? this.data : this.parse(raw);
    this.raw = raw; this.data = data; this.loaded = true;
    return raw !== null;
  }
  refresh() {
    const task = this.pending.then(async () => {
      if (!this.loaded) fail("活动修正尚未载入，已停止操作");
      const raw = await this.io.read();
      if (raw === this.raw) return;
      if (raw === null) fail("活动修正文件已移走，请恢复后重载插件");
      const data = this.parse(raw); this.raw = raw; this.data = data;
    });
    this.pending = task.catch(() => {}); return task;
  }
  get(key) { return this.data.edits[key] ? clone(this.data.edits[key]) : null; }
  read() { return clone(this.data); }
  change(uid, subjectId, event, change, expectedRevision = 0) {
    return this.changeMany(uid, [{ subjectId, event, change, expectedRevision }]).then(receipts => receipts[0]);
  }
  changeMany(uid, updates) {
    const task = this.pending.then(async () => {
      if (!this.loaded) fail("活动修正尚未载入，已停止操作");
      if (!positiveID(uid) || !Array.isArray(updates) || !updates.length) fail("活动账号或作品无效");
      if (await this.io.read() !== this.raw) fail("活动修正文件已在外部修改，请刷新活动页后重试");
      const next = clone(this.data), stamp = this.now(), seen = new Set(), receipts = [];
      for (const { subjectId, event, change, expectedRevision = 0 } of updates) {
        if (!positiveID(subjectId) || !change || typeof change !== "object") fail("活动账号或作品无效");
        const source = snapshot(event, subjectId), key = keyFor(uid, subjectId, source.id), before = this.get(key);
        if (seen.has(key)) fail("同一批次不能重复修改一条活动"); seen.add(key);
        if (event.uid != null && event.uid !== uid) fail("活动不属于当前账号，已停止操作");
        if ((before?.revision || 0) !== expectedRevision) fail("这条活动刚刚被修改，请重新打开后再操作");
        const patch = before ? clone(before) : { uid, subjectId, eventId: source.id, time: null, timeEvidence: "", deletedAt: null, revision: 0, snapshot: source };
        // Never replace a user's correction with a freshly downloaded source payload.
        if (Object.hasOwn(change, "deleted")) {
          if (typeof change.deleted !== "boolean") fail("删除状态无效");
          patch.deletedAt = change.deleted ? patch.deletedAt || stamp : null;
        }
        if (Object.hasOwn(change, "time")) {
          const time = change.time === null ? null : parseTime(change.time?.value, change.time?.offset);
          if (change.time !== null && !time) fail("请输入有效的年份、年月、日期或日期时间");
          patch.time = time;
          if (time === null) patch.timeEvidence = "";
        }
        if (Object.hasOwn(change, "timeEvidence")) {
          if (!validEvidence(change.timeEvidence)) fail("时间依据必须是至多 2000 字的文本");
          patch.timeEvidence = change.timeEvidence.trim();
        }
        patch.updatedAt = stamp; patch.revision++;
        next.edits[key] = patch;
        receipts.push({ key, before, after: clone(patch) });
      }
      validate(next);
      const text = JSON.stringify(next, null, 2) + "\n";
      await this.io.write(text, this.raw);
      this.raw = text; this.data = next; this.required = true;
      return receipts;
    });
    this.pending = task.catch(() => {}); return task;
  }
}

module.exports = { HistoryStore, validate, snapshot, keyFor };
