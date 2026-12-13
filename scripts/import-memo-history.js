"use strict";

// Local, reversible date corrections only. Never constructs or calls HTTP clients.
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const H = require("../completion-history");
const Time = require("../history-time");
const Links = require("../history-links");
const { HistoryStore } = require("../history-store");
const { validateCache } = require("../timeline");
const digest = text => crypto.createHash("sha256").update(text).digest("hex");

function buildPlan(account, entries, edits, manifest) {
  assert.equal(account.uid, manifest.uid, "备忘录计划与当前账号不一致");
  const records = H.buildHistory(account, entries, edits).records, all = H.activityRows(account, edits);
  const notes = new Map(entries.map(n => [n.fm.bgm_id, n.fm])), planned = new Map(), skipped = [];
  const add = (row, time, timeEvidence, source) => {
    assert(row && row.cat === 3, "未找到整部完成活动");
    if (edits.edits[row.key]) { skipped.push({ key: row.key, reason: "保留已有手动修正" }); return; }
    if (planned.has(row.key)) throw Error("计划重复修改同一作品活动");
    assert.equal(typeof timeEvidence, "string"); assert(timeEvidence.length <= 2000);
    const parsed = time == null ? null : Time.parseTime(time, account.offset); assert(time == null || parsed, "计划日期无效");
    const title = notes.get(row.subjectId)?.title || row.subject.title, air = notes.get(row.subjectId)?.air_date;
    assert(!parsed || !air || parsed.value.length < 10 || parsed.value.slice(0, 10) >= air, `拟定日期早于本地首播资料：${title}`);
    planned.set(row.key, { key: row.key, title, subjectId: row.subjectId, event: row, expectedRevision: row.revision,
      change: { time: parsed, timeEvidence }, source });
  };
  for (const item of manifest.items) {
    const key = `${account.uid}:${item.subjectId}:${item.eventId}`;
    if (edits.edits[key]) { skipped.push({ key, reason: "保留已有手动修正" }); continue; }
    if (item.range) {
      assert(Array.isArray(item.range) && item.range.length === 2 && item.range.every(v => Time.parseTime(v)), "推定范围无效");
      assert(item.range[0] <= item.range[1] && item.time >= item.range[0].slice(0, item.time.length) && item.time <= item.range[1].slice(0, item.time.length), "拟定日期超出依据范围");
    }
    const record = records.find(r => r.subjectId === item.subjectId && r.eventId === item.eventId);
    assert(record, `计划的完成记录不存在：${item.subjectId}:${item.eventId}`);
    add(all.find(r => r.key === record.key), item.time, item.timeEvidence, item.source);
  }
  const pendingIDs = new Set(manifest.pendingEventIDs);
  for (const record of records.filter(r => pendingIDs.has(r.eventId))) {
    if (!planned.has(record.key) && !skipped.some(s => s.key === record.key)) add(all.find(r => r.key === record.key), null,
      "待核对：注册 Bangumi 时集中补录的旧作品，活动时间是入库时间；本批尚未可靠对应实际完成日期。", "早期批量入库，保留待核对");
  }
  return { uid: account.uid, changes: [...planned.values()], skipped, deferred: manifest.deferred || [] };
}

async function applyPlan(store, plan, writeReceipt) {
  const before = store.read();
  const receipt = { version: 1, uid: plan.uid, createdAt: new Date().toISOString(),
    items: plan.changes.map(r => ({ key: r.key, subjectId: r.subjectId, eventId: r.event.id, title: r.title,
      before: before.edits[r.key] || null, afterTime: r.change.time, afterEvidence: r.change.timeEvidence, afterRevision: r.expectedRevision + 1 })) };
  await writeReceipt(receipt); // Exclusive, durable recovery record before changing user data.
  await store.changeMany(plan.uid, plan.changes);
  return receipt;
}

async function undo(store, receipt) {
  assert.equal(receipt.version, 1); assert(Number.isSafeInteger(receipt.uid) && receipt.uid > 0);
  const updates = receipt.items.map(item => {
    const current = store.get(item.key);
    assert(current && current.uid === receipt.uid && current.subjectId === item.subjectId && current.eventId === item.eventId &&
      item.key === `${receipt.uid}:${item.subjectId}:${item.eventId}`, "恢复记录关联不正确");
    assert(current.revision === item.afterRevision && JSON.stringify(current.time) === JSON.stringify(item.afterTime) &&
      current.timeEvidence === item.afterEvidence, "导入后已有新的编辑，不能整批覆盖，请逐条核对");
    return { subjectId: item.subjectId, event: current.snapshot, expectedRevision: current.revision,
      change: { time: item.before?.time || null, timeEvidence: item.before?.timeEvidence || "" } };
  });
  return store.changeMany(receipt.uid, updates);
}

const md = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\\|[\]*`]/g, c => "\\" + c).replace(/[\r\n]+/g, " ");
function report(plan, vault) {
  const dated = plan.changes.filter(c => c.change.time), pending = plan.changes.filter(c => !c.change.time);
  const lines = ["# 历史观看日期整理 · 2026-10-25", "", `本批已更正 **${dated.length} 条**完成记录，其中 ${dated.filter(c => c.change.timeEvidence).length} 条带推定依据；另有 ${pending.length} 条旧番保留日期待核对。`, "",
    "仅修改本地观看日期及时间依据。原始 Bangumi 活动、收藏状态、评分、章节进度与热力图均保留。点击日期可进入具体活动修改；时间依据留空表示明确，填写说明表示推定。", "",
    "依据：[历史笔记](../历史条目整理依据/历史笔记.md)。本传、季度、剧场版分别对应；没有给系列自动补季数，没有增加观看轮次，没有删除任何活动。", "",
    "## 已整理", "", "| 作品 | 观看日期（点击定位活动） | 时间依据 | 备忘录定位 |", "| --- | --- | --- | --- |"];
  for (const r of dated) {
    const uri = Links.create({ vault, uid: plan.uid, subjectId: r.subjectId, eventId: r.event.id });
    lines.push(`| ${md(r.title)} | [${md(Time.label(r.change.time))}](${uri}) | ${md(r.change.timeEvidence) || "明确"} | ${md(r.source)} |`);
  }
  lines.push("", "## 仍待核对", "", "包括首份备忘录中顺序不可靠的作品、系列范围不明、补记与重复提及、未看完条目以及未在本批逐条对应的作品。已有完成记录继续保留，不把入库日认作观看日。", "",
    "| 作品 | 活动入口 |", "| --- | --- |");
  for (const r of pending) lines.push(`| ${md(r.title)} | [日期待核对](${Links.create({ vault, uid: plan.uid, subjectId: r.subjectId, eventId: r.event.id })}) |`);
  if (plan.deferred.length) {
    lines.push("", "## 另行核对的情况", "", "| 作品／范围 | 原因 |", "| --- | --- |");
    for (const item of plan.deferred) lines.push(`| ${md(item.title)} | ${md(item.reason)} |`);
  }
  lines.push("", "本批恢复依据保存于同目录的 history-imports 收据中。需要整批撤销时，使用对应收据；若导入后已有新的手动编辑，整批撤销会停止，避免覆盖后续修正。", "");
  return lines.join("\n");
}

async function run(root, manifestFile, apply = false) {
  const plugin = path.join(root, ".obsidian/plugins/media-library"), raw = new Map();
  const read = async file => { const text = await fs.readFile(file, "utf8"); raw.set(file, text); return JSON.parse(text); };
  const config = await read(path.join(plugin, "data.json")), cache = validateCache(await read(path.join(plugin, "activity-cache.json"))),
    library = await read(path.join(root, "AnimeStream/library.json")), manifest = await read(manifestFile);
  const account = cache.accounts[cache.bindings[config.settings.username]]; assert(account, "找不到当前账号活动");
  for (const source of manifest.sources || []) assert.equal(digest(await fs.readFile(path.join(root, source.path))), source.sha256, "备忘录依据发生变化，请重新核对计划");
  const store = new HistoryStore(path.join(root, "AnimeStream/history-edits.json"), { required: config.historyStorage === 1 }); await store.load();
  const plan = buildPlan(account, library.entries, store.read(), manifest);
  const counts = { dated: plan.changes.filter(r => r.change.time).length, pending: plan.changes.filter(r => !r.change.time).length,
    estimated: plan.changes.filter(r => r.change.time && r.change.timeEvidence).length, skipped: plan.skipped.length };
  if (!apply) return { applied: false, counts };
  assert(plan.changes.length, "没有需要应用的修改");
  for (const [file, text] of raw) assert.equal(await fs.readFile(file, "utf8"), text, "输入在导入前发生变化，已停止");
  const receiptFile = manifestFile.replace(/\.json$/, "-receipt.json"); assert.notEqual(receiptFile, manifestFile);
  const prior = H.buildHistory(account, library.entries, store.read()).records;
  await applyPlan(store, plan, receipt => fs.writeFile(receiptFile, JSON.stringify({ ...receipt, sourceDigests: Object.fromEntries([...raw].map(([f, t]) => [path.relative(root, f), digest(t)])) }, null, 2) + "\n", { encoding: "utf8", flag: "wx" }));
  // Check invariants against immutable input; the JSON history store is the only authority changed.
  for (const [file, text] of raw) assert.equal(await fs.readFile(file, "utf8"), text, "来源数据发生变化，请检查导入收据");
  const after = H.buildHistory(account, library.entries, store.read()).records;
  assert.deepEqual(after.map(r => `${r.key}:${r.round}`).sort(), prior.map(r => `${r.key}:${r.round}`).sort(), "导入不得改变完成活动和轮次");
  const reportFile = path.join(root, "AnimeStream/历史日期整理-2026-10-25.md");
  await fs.writeFile(reportFile, report(plan, path.basename(root)), { encoding: "utf8", flag: "wx" });
  return { applied: true, counts, receipt: receiptFile, report: reportFile };
}

if (require.main === module) {
  const root = path.resolve(process.argv[2]), file = path.resolve(root, process.argv[3]);
  (process.argv.includes("--undo") ? (async () => {
    const receipt = JSON.parse(await fs.readFile(file, "utf8")), store = new HistoryStore(path.join(root, "AnimeStream/history-edits.json"), { required: true });
    await store.load(); const receipts = await undo(store, receipt); return { undone: receipts.length };
  })() : run(root, file, process.argv.includes("--apply")))
    .then(result => process.stdout.write(JSON.stringify(result, null, 2) + "\n")).catch(e => { process.stderr.write(e.message + "\n"); process.exitCode = 1; });
}
module.exports = { buildPlan, applyPlan, undo, report, run };
