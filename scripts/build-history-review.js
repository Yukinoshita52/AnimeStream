"use strict";

// Read-only review: candidate flags never delete, correct or synthesize activity data.
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const H = require("../completion-history");
const Time = require("../history-time");
const { HistoryStore } = require("../history-store");
const { validateCache } = require("../timeline");
const Links = require("../history-links");

function analyze(account, entries, edits) {
  const records = H.buildHistory(account, entries, edits).records, notes = new Map(entries.map(n => [n.fm.bgm_id, n.fm]));
  const subjects = new Map(), days = new Map(), batches = new Map(), focused = new Map();
  const ref = r => ({ eventId: r.eventId ?? r.id, subjectId: r.subjectId, recordedAt: Time.recordedTime(r.createdAt, account.offset),
    correctedTime: r.corrected ? r.time : null, watchedTime: r.watchedTime || null, timeEvidence: r.timeEvidence || "" });
  const titleOf = id => notes.get(id)?.title || subjects.get(id)?.[0].title || `条目 ${id}`;
  const typeOf = id => notes.get(id)?.subject_type || subjects.get(id)?.[0].mediaType || 2;
  const focus = (id, reason, action, events) => {
    const item = focused.get(id) || { subjectId: id, title: titleOf(id), mediaType: typeOf(id), reasons: [], actions: [], events: [] };
    if (!item.reasons.includes(reason)) item.reasons.push(reason);
    if (!item.actions.includes(action)) item.actions.push(action);
    for (const r of events) if (!item.events.some(e => e.eventId === (r.eventId ?? r.id))) item.events.push(ref(r));
    focused.set(id, item);
  };
  for (const r of records) {
    for (const [map, key] of [[subjects, r.subjectId], [days, r.date]]) { if (!map.has(key)) map.set(key, []); map.get(key).push(r); }
    if (r.grouped) { if (!batches.has(r.eventId)) batches.set(r.eventId, []); batches.get(r.eventId).push(r); }
  }
  const repeats = [...subjects].filter(([, rs]) => rs.length > 1).map(([id, rs]) => {
    const comment = notes.get(id)?.bangumi_comment || "", nums = { 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    const claims = [...comment.matchAll(/([二两三四五六七八九十]|\d{1,2})刷/g)].map(m => nums[m[1]] || Number(m[1]));
    const claimed = Math.max(0, ...claims);
    let advice = "确认是否真实重看；有效记录保留，误标才本地删除，补录日期可独立更正";
    if (claimed > rs.length) {
      const reason = `当前吐槽提到 ${claimed} 刷，但可用整部完成活动只有 ${rs.length} 条`;
      advice = "核对缺少的观看轮次；需要本地补录历史，删除或改日期不能补出缺失的完成活动";
      focus(id, reason, advice, rs);
    } else if (claimed >= 2) advice = "吐槽明确提到重看；不要因重复直接删除，优先核对各次实际日期";
    for (let i = 1; i < rs.length; i++) if (rs[i].createdAt - rs[i - 1].createdAt <= 86400) {
      focus(id, "两次整部完成标记间隔不足 24 小时", "确认是再次看完还是改评分、重复标记；仅将确认无效的一条在本地删除", [rs[i - 1], rs[i]]);
    }
    return { subjectId: id, title: titleOf(id), mediaType: typeOf(id), count: rs.length, claimed: claimed || null, advice, events: rs.map(ref) };
  });
  for (const r of records) {
    const airDate = notes.get(r.subjectId)?.air_date;
    if (!r.corrected && /^\d{4}-\d{2}-\d{2}$/.test(airDate || "") && r.date < airDate) {
      focus(r.subjectId, `完成标记 ${r.date} 早于本地发行 / 首播日期 ${airDate}`,
        "核对条目、日期及是否存在先行上映等不同口径；仅凭先后差异不能认定为误标", [r]);
    }
  }
  const episodes = new Map(), episodeChecks = [];
  for (const r of H.activityRows(account, edits).filter(r => !r.deleted && r.cat === 4 && r.detail.episode)) {
    const key = `${r.subjectId}:${r.detail.episode.id}`;
    if (!episodes.has(key)) episodes.set(key, []); episodes.get(key).push(r);
  }
  for (const rs of episodes.values()) {
    rs.sort((a, b) => a.createdAt - b.createdAt);
    const watched = rs.filter(r => r.detail.action === "看过"), related = new Set(), reasons = [];
    for (let i = 1; i < watched.length; i++) if (watched[i].createdAt - watched[i - 1].createdAt <= 7 * 86400) {
      related.add(watched[i - 1]); related.add(watched[i]);
      if (!reasons.includes("七天内同一章节重复标记看过")) reasons.push("七天内同一章节重复标记看过");
    }
    for (let i = 1; i < rs.length; i++) if (rs[i].createdAt - rs[i - 1].createdAt <= 600 && rs[i].detail.action !== rs[i - 1].detail.action) {
      related.add(rs[i - 1]); related.add(rs[i]);
      if (!reasons.includes("十分钟内同一章节反复改变标记")) reasons.push("十分钟内同一章节反复改变标记");
    }
    if (!related.size) continue;
    const item = rs[0], sorted = [...related].sort((a, b) => a.createdAt - b.createdAt), label = `${item.detail.episode.type === 1 ? "特别篇" : "第"} ${item.detail.episode.sort ?? "未知"}${item.detail.episode.type === 1 ? "" : " 集"}`;
    const check = { subjectId: item.subjectId, title: notes.get(item.subjectId)?.title || item.subject.title, episodeId: item.detail.episode.id,
      episode: label, reasons, events: sorted.map(r => ({ ...ref(r), action: r.detail.action })) };
    episodeChecks.push(check);
    focus(item.subjectId, `${label}：${reasons.join("；")}`, "核对是否为操作测试、误点或真实重看；清理只改变本地活动，不撤销 Bangumi 当前进度", sorted);
  }
  const denseDays = [...days].filter(([, rs]) => rs.length >= 10).map(([date, rs]) => ({ date, total: rs.length,
    batchCapsules: new Set(rs.filter(r => r.grouped).map(r => r.eventId)).size,
    pending: rs.filter(r => !r.corrected).map(r => ({ subjectId: r.subjectId, title: r.title, mediaType: r.mediaType, ...ref(r) })) }));
  const denseDates = new Set(denseDays.map(d => d.date));
  const otherBatches = [...batches].filter(([, rs]) => !denseDates.has(rs[0].date)).map(([eventId, rs]) => ({ eventId,
    recordedAt: Time.recordedTime(rs[0].createdAt, account.offset), works: rs.map(r => ({ subjectId: r.subjectId, title: r.title, mediaType: r.mediaType, corrected: r.corrected })) }));
  const candidateIDs = new Set([...focused.keys(), ...repeats.map(r => r.subjectId), ...denseDays.flatMap(d => d.pending.map(r => r.subjectId)),
    ...otherBatches.flatMap(b => b.works.filter(w => !w.corrected).map(w => w.subjectId))]);
  return { uid: account.uid, offset: account.offset, sourceComplete: account.complete === true && !account.job && account.detailsVersion === 1,
    sourceEvents: Object.keys(account.events).length, completedRecords: records.length, completedSubjects: subjects.size,
    undatedRecords: records.filter(r => !r.watchedTime).length, editedAssociations: Object.values(edits.edits || {}).filter(p => p.uid === account.uid).length,
    candidates: candidateIDs.size, focused: [...focused.values()], repeats, episodeChecks, denseDays, otherBatches,
    allCompletions: records.map(r => ({ subjectId: r.subjectId, title: r.title, mediaType: r.mediaType, round: r.round, ...ref(r) })) };
}

const md = value => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/\\/g, "\\\\").replace(/[\[\]|*_`]/g, ch => "\\" + ch).replace(/[\r\n]+/g, " ");

function renderMarkdown(report, { vaultName }) {
  const candidates = new Map();
  const add = (work, reason, events) => {
    const row = candidates.get(work.subjectId) || { ...work, reasons: new Set(), events: new Map(), focused: false };
    row.reasons.add(reason);
    for (const e of events) row.events.set(e.eventId, e);
    candidates.set(work.subjectId, row);
    return row;
  };
  for (const r of report.focused) add(r, r.reasons.join("；") + "。" + r.actions.join("；"), r.events).focused = true;
  for (const r of report.repeats) add(r, `${r.count} 条整部完成活动。${r.advice}`, r.events);
  for (const d of report.denseDays) for (const r of d.pending) add(r, `${d.date} 集中标记了 ${d.total} 部作品，核对实际完成日期`, [r]);
  for (const b of report.otherBatches) for (const r of b.works.filter(w => !w.corrected)) add(r, "批量标记整部完成，核对实际日期", [{ ...b, subjectId: r.subjectId }]);
  assert.equal(candidates.size, report.candidates, "核对清单存在遗漏");
  const link = (r, e) => Links.create({ vault: vaultName, uid: report.uid, subjectId: r.subjectId, eventId: e?.eventId });
  const lines = ["# Bangumi 待核对条目", "", `生成时间：${md(report.generatedAt)}（北京时间）。共 **${candidates.size} 部**候选作品，已按作品去重。`, "",
    "- 在 Obsidian 的阅读视图中点击作品名，进入该条目的活动时间线；点击日期，直接定位对应活动。源码编辑模式可按 Ctrl 点击链接。",
    "- 在条目活动页点击时间修改，或使用“删除 / 已删除 / 恢复”。删除、恢复和时间更正只影响本地，后续 Bangumi 同步保留这些修正，绝不删除 Bangumi 已存在的活动。",
    "- 表格的“状态”和“备注”可直接编辑，例如改为“已核对”“日期待补”。修改表格不会直接修改活动数据；有效记录保留，确认误标后才删除。",
    "- 收藏标记时间不一定是实际观看时间。忘记日期时可以只填年或月，也可保持未知；真实重看应保留。目前尚无补录缺失完成历史的入口，改日期不能增加观看轮次。",
    "- 这是一份静态核对清单，不会自动覆盖你的勾查结果。以下原因只是线索，不能自动认定记录错误。", "",
    `来源：${report.sourceEvents} 条本地活动；${report.sourceComplete ? "当前缓存历史已读取完成" : "历史尚未读完，候选可能继续补充"}。`, ""];
  const groups = [["重点核对", r => r.focused], ["动画 · 其他候选", r => !r.focused && r.mediaType === 2],
    ["书籍 · 其他候选", r => !r.focused && r.mediaType === 1], ["其他类型", r => !r.focused && ![1, 2].includes(r.mediaType)]];
  for (const [title, filter] of groups) {
    const rows = [...candidates.values()].filter(filter);
    if (!rows.length) continue;
    lines.push(`## ${title}（${rows.length} 部）`, "", "| 状态 | 条目 | 核对原因 | 具体活动（点击日期定位） | 备注 |", "| --- | --- | --- | --- | --- |");
    for (const r of rows) {
      const events = [...r.events.values()].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.eventId - b.eventId);
      const refs = events.map(e => `[${md(e.recordedAt.replace("T", " "))}](${link(r, e)})${e.correctedTime ? "（已改本地时间）" : ""}`).join("<br>");
      lines.push(`| 待核对 | [${md(r.title)}](${link(r)}) | ${[...r.reasons].map(md).join("<br>")} | ${refs} |  |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

async function writeMarkdown(root, report) {
  const file = path.join(root, "AnimeStream", "待核对条目.md");
  // Never replace the user's status or notes on a later generation.
  await fs.writeFile(file, renderMarkdown(report, { vaultName: path.basename(root) }), { encoding: "utf8", flag: "wx" });
  return file;
}

const esc = v => String(v ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const work = r => `<a href="https://bgm.tv/subject/${r.subjectId}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a><br><small>条目 ${r.subjectId}</small>`;
const events = rows => rows.map(e => `${esc(e.recordedAt.replace("T", " "))}${e.action ? ` · ${esc(e.action)}` : ""}<br><small>活动 ${e.eventId}</small>`).join("<br>");
function table(headers, rows) {
  return `<div class="table-wrap"><table><thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(cells => `<tr>${cells.map(c => `<td>${c}</td>`).join("")}</tr>`).join("\n")}</tbody></table></div>`;
}
function render(report) {
  const parts = [`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bangumi 本地活动待核对清单</title>
<style>:root{color-scheme:light dark}body{font-family:"Microsoft YaHei UI","PingFang SC",sans-serif;max-width:1160px;margin:32px auto;padding:0 20px;color:CanvasText;background:Canvas;line-height:1.7}h1{font-size:24px}h2{font-size:19px;margin-top:28px}h3{font-size:16px}small{color:GrayText;font-size:12px}.table-wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{padding:10px 12px;text-align:left;vertical-align:top;border-bottom:1px solid color-mix(in srgb,CanvasText 16%,Canvas)}th{font-weight:600}td:first-child{min-width:160px}a{color:LinkText;overflow-wrap:anywhere}summary{cursor:pointer;font-weight:600;padding:12px 0}nav{display:flex;flex-wrap:wrap;gap:16px}code{overflow-wrap:anywhere}p{max-width:80ch}@media(max-width:500px){body{padding:0 12px;margin:18px auto}th,td{padding:8px;min-width:110px}td:first-child{min-width:130px}}</style></head><body>
<h1>Bangumi 本地活动待核对清单</h1><p>账号 ${report.uid} · 生成于 ${esc(report.generatedAt)} · UTC${report.offset >= 0 ? "+" : ""}${report.offset}</p>
<p>已读取 ${report.sourceEvents} 条活动，得到 ${report.completedRecords} 条整部完成标记、${report.completedSubjects} 部作品。${report.undatedRecords} 条观看日期待核对。以下是人工核对候选，不表示记录一定错误；本报告没有更改收藏、原始活动或本地修正。</p>
<p><strong>永久约定：不删除、不修改 Bangumi 已有活动。删除、恢复和改时间只作用于本地。</strong>未收录的真实观看轮次不能通过删除或改日期补齐；当前版本尚无独立补录缺失完成历史的入口。</p>
<nav><a href="#focus">重点核对 ${report.focused.length} 部</a><a href="#repeat">多次完成 ${report.repeats.length} 部</a><a href="#dense">集中标记日期</a><a href="#episodes">单集操作核对</a><a href="#batch">其他批量标记</a><a href="#all">全部完成活动</a></nav>`];
  parts.push(`<h2 id="focus">建议先核对的作品</h2>` + table(["作品", "需要核对什么", "定位记录", "可采取的本地处理"], report.focused.map(r => [work(r), r.reasons.map(esc).join("<br>"), events(r.events), r.actions.map(esc).join("<br>")])));
  parts.push(`<h2 id="repeat">全部多次完成作品</h2><p>不同活动 ID 默认分别计数；这里包含真实重看，不能按重复次数自动删除。</p>` + table(["作品", "整部完成数", "原始标记时间与活动 ID", "核对提示"], report.repeats.map(r => [work(r), esc(r.count), events(r.events), esc(r.advice)])));
  parts.push(`<h2 id="dense">集中标记日期</h2><p>一天大量标记通常需要核对“记录日期”和“实际完成日期”。有效的历史补记可保留，仅更正本地时间；忘记具体日期时可只填写年或月，也可保持未知。</p>`);
  for (const d of report.denseDays) parts.push(`<details><summary>${d.date} · ${d.total} 条整部完成 · ${d.batchCapsules} 条批量胶囊 · ${d.pending.length} 条日期待核对</summary>` + table(["作品", "类型", "原始标记与活动 ID"], d.pending.map(r => [work(r), r.mediaType === 1 ? "书籍" : "动画", events([r])])) + `</details>`);
  parts.push(`<h2 id="episodes">单集操作核对</h2><p>仅列出七天内同一章节重复看过，或十分钟内改变状态的记录，阈值只是定位线索。单集清理不增加或减少整部完成数，也不回滚远端进度。</p>` + table(["作品与章节", "原因", "原始活动"], report.episodeChecks.map(r => [work(r) + `<br>${esc(r.episode)}<br><small>章节 ${r.episodeId}</small>`, r.reasons.map(esc).join("<br>"), events(r.events)])));
  parts.push(`<details id="batch"><summary>其他批量完成胶囊 · ${report.otherBatches.length} 条（按需核对日期）</summary>` + table(["标记时间与活动 ID", "包含作品"], report.otherBatches.map(b => [events([b]), b.works.map(w => `${esc(w.title)} <small>[${w.subjectId}]${w.corrected ? " 已改本地时间" : ""}</small>`).join("<br>")])) + `</details>`);
  parts.push(`<details id="all"><summary>全部有效整部完成活动 · ${report.completedRecords} 条</summary>` + table(["作品", "来源顺序", "原始记录", "本地观看时间"], report.allCompletions.map(r => [work(r), `第 ${r.round} 次完成标记`, events([r]), r.watchedTime ? esc(Time.label(r.watchedTime)) + (r.timeEvidence ? " · 推定" : "") : "日期待核对"])) + `</details>`);
  parts.push(`<p><small>候选分类存在交集，共涉及 ${report.candidates} 部作品。来源完整性：${report.sourceComplete ? "当前缓存历史已读取完成" : "当前历史尚未读取完成，结果可能补充"}。来源摘要 ${esc(report.sourceDigest)}。</small></p></body></html>`);
  return parts.join("\n");
}

async function generate(root, { markdown = false } = {}) {
  const plugin = path.join(root, ".obsidian/plugins/media-library"), hashes = new Map();
  const read = async file => { const text = await fs.readFile(file, "utf8"); hashes.set(file, crypto.createHash("sha256").update(text).digest("hex")); return JSON.parse(text); };
  const config = await read(path.join(plugin, "data.json")), cache = validateCache(await read(path.join(plugin, "activity-cache.json"))), library = await read(path.join(root, "AnimeStream/library.json"));
  const account = cache.accounts[cache.bindings[config.settings.username]];
  if (!account) throw new Error("尚未找到当前账号的本地活动，请先同步后再生成清单");
  const store = new HistoryStore(path.join(root, "AnimeStream/history-edits.json"), { required: config.historyStorage === 1 }); await store.load();
  if (store.raw !== null) hashes.set(store.file, crypto.createHash("sha256").update(store.raw).digest("hex"));
  const report = analyze(account, library.entries, store.read());
  report.generatedAt = new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
  report.sourceDigest = hashes.get(path.join(plugin, "activity-cache.json")).slice(0, 16);
  assert.equal(new Set(report.allCompletions.map(r => `${r.subjectId}:${r.eventId}`)).size, report.completedRecords);
  for (const [file, digest] of hashes) assert.equal(crypto.createHash("sha256").update(await fs.readFile(file, "utf8")).digest("hex"), digest, "数据在生成期间变化，请重新生成");
  const output = path.join(plugin, "test-artifacts", `history-review-${Time.recordedTime(Math.floor(Date.now() / 1000), 8).slice(0, 10)}`);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output + ".json", JSON.stringify(report, null, 2) + "\n", "utf8");
  await fs.writeFile(output + ".html", render(report), "utf8");
  return { html: output + ".html", ...(markdown ? { markdown: await writeMarkdown(root, report) } : {}), counts: { focused: report.focused.length, repeated: report.repeats.length, episodes: report.episodeChecks.length,
    dense: report.denseDays.map(d => ({ date: d.date, count: d.total })), candidates: report.candidates, completions: report.completedRecords },
    focus: report.focused.map(r => ({ id: r.subjectId, title: r.title, reasons: r.reasons })) };
}

if (require.main === module) generate(path.resolve(process.argv[2] || path.join(__dirname, "../../../..")), { markdown: process.argv.includes("--markdown") })
  .then(result => process.stdout.write(JSON.stringify(result, null, 2) + "\n")).catch(error => { process.stderr.write(error.message + "\n"); process.exitCode = 1; });
module.exports = { analyze, render, renderMarkdown, writeMarkdown, generate };
