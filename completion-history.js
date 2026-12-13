"use strict";

const Details = require("./activity-detail");
const { dayKey } = require("./timeline");
const Time = require("./history-time");
const DONE_TYPES = { 看过: 2, 读过: 1, 听过: 3, 玩过: 4 };
const MEDIA_TYPES = new Set([1, 2, 3, 4, 6]);
const positiveID = n => Number.isSafeInteger(n) && n > 0;
const compare = (a, b) => a.createdAt - b.createdAt || a.id - b.id;

function eventsFor(account) {
  const events = new Map();
  for (const event of Object.values(account?.events || {})) {
    if (!positiveID(event?.id) || !Number.isSafeInteger(event.createdAt) || event.createdAt < 0 || event.createdAt > 253402250399 ||
      event.uid != null && event.uid !== account.uid || events.has(event.id)) continue;
    const detail = Details.normalize(event.detail);
    events.set(event.id, { id: event.id, createdAt: event.createdAt, cat: event.cat, ...(detail ? { detail } : {}) });
  }
  return [...events.values()].sort(compare);
}

// Join immutable remote facts with durable local edits, at work-association granularity.
// Cache eviction / a full remote scan must never garbage-collect a user's tombstone.
function activityRows(account, edits = { edits: {} }, subjectId = null) {
  if (!positiveID(account?.uid)) return [];
  const rows = new Map(), sourceIDs = new Set();
  const add = (event, subject, sourceMissing = false) => {
    if (subjectId != null && subject.id !== subjectId) return;
    const key = `${account.uid}:${subject.id}:${event.id}`, patch = edits?.edits?.[key];
    const time = patch?.time || Time.parseTime(Time.recordedTime(event.createdAt, account.offset), account.offset);
    rows.set(key, { ...event, key, subjectId: subject.id, subject, recordedAt: event.createdAt,
      time, timeEvidence: patch?.timeEvidence || "", corrected: !!patch?.time, deleted: !!patch?.deletedAt, revision: patch?.revision || 0, sourceMissing });
  };
  for (const event of eventsFor(account)) {
    sourceIDs.add(event.id);
    if ([3, 4].includes(event.cat)) for (const subject of event.detail?.subjects || []) add(event, subject);
  }
  for (const [key, patch] of Object.entries(edits?.edits || {})) {
    if (patch.uid !== account.uid || key !== `${account.uid}:${patch.subjectId}:${patch.eventId}` || rows.has(key)) continue;
    const event = patch.snapshot, subject = event?.detail?.subjects.find(s => s.id === patch.subjectId);
    if (subject) add(event, subject, !sourceIDs.has(event.id));
  }
  return [...rows.values()].sort((a, b) => b.time.value.localeCompare(a.time.value) || b.createdAt - a.createdAt || b.id - a.id);
}

// One distinct whole-work completion capsule means one round, even without episode evidence.
// Always number the full history before applying year/media filters in a view.
function buildHistory(account, entries = [], edits) {
  const events = eventsFor(account), local = new Map(entries.filter(n => positiveID(n?.fm?.bgm_id)).map(n => [n.fm.bgm_id, n.fm]));
  const last = new Map(), records = [];
  if (!positiveID(account?.uid)) return { records, years: [], sourceComplete: false, missingDetails: 0 };
  const associations = activityRows(account, edits).filter(r => !r.deleted).sort(compare);
  for (const event of associations) {
    const d = event.detail;
    if (event.cat !== 3 || !d || !Object.hasOwn(DONE_TYPES, d.action) && d.action !== "完成") continue;
    for (const subject of [event.subject]) {
      const fm = local.get(subject.id), previous = last.get(subject.id);
      const mediaType = MEDIA_TYPES.has(subject.type) ? subject.type : MEDIA_TYPES.has(fm?.subject_type) ? fm.subject_type : DONE_TYPES[d.action] || 0;
      const record = {
        key: `${account.uid}:${subject.id}:${event.id}`, subjectId: subject.id, eventId: event.id,
        round: (previous?.round || 0) + 1, createdAt: event.createdAt, date: dayKey(event.createdAt, account.offset),
        time: event.time, timeEvidence: event.timeEvidence, watchedTime: event.corrected || !event.timeEvidence ? event.time : null,
        corrected: event.corrected, sourceMissing: event.sourceMissing,
        mediaType, title: typeof fm?.title === "string" && fm.title.trim() ? fm.title.trim() : subject.title,
        recordedTitle: subject.title, cover: typeof fm?.cover === "string" ? fm.cover : "",
        action: d.action, grouped: d.subjects.length > 1 || !!d.subjectCount,
        ...(d.rating != null ? { rating: d.rating } : {}), ...(d.note ? { note: d.note } : {}),
        ...(previous ? { previous: { id: previous.eventId, createdAt: previous.createdAt } } : {})
      };
      records.push(record); last.set(subject.id, record);
    }
  }
  return {
    records, years: [...new Set(records.map(r => Number(r.date.slice(0, 4))))].sort((a, b) => b - a),
    sourceComplete: account.complete === true && account.detailsVersion === Details.VERSION && !account.job,
    missingDetails: events.filter(e => !e.detail).length
  };
}

function roundEvents(account, record, edits) {
  if (!record || record.key !== `${account?.uid}:${record.subjectId}:${record.eventId}`) return [];
  const events = activityRows(account, edits, record.subjectId).filter(e => !e.deleted).sort(compare), end = events.find(e => e.id === record.eventId);
  if (!end || end.cat !== 3 || !end.detail?.subjects.some(s => s.id === record.subjectId)) return [];
  return events.filter(e => (!record.previous || compare(e, record.previous) > 0) && compare(e, end) <= 0 &&
    [3, 4].includes(e.cat) && e.detail?.subjects.some(s => s.id === record.subjectId));
}

// Group the full effective history before a view paginates. Partial dates stay partial.
function timelineGroups(records) {
  const groups = new Map();
  const rows = records.map(row => ({ ...row, displayTime: row.watchedTime })).sort((a, b) =>
    (b.displayTime?.value || "").localeCompare(a.displayTime?.value || "") || b.createdAt - a.createdAt || b.eventId - a.eventId);
  for (const row of rows) {
    const key = row.displayTime?.value.slice(0, 7) || "unknown";
    if (!groups.has(key)) groups.set(key, { key, title: key === "unknown" ? "时间未记" : key.length === 4 ?
      `${key} 年 · 月份未记` : `${key.slice(0, 4)} 年 ${Number(key.slice(5))} 月`, records: [] });
    groups.get(key).records.push(row);
  }
  return [...groups.values()];
}

module.exports = { buildHistory, roundEvents, activityRows, timelineGroups };
