"use strict";

const VERSION = 1;
const COLLECTION = { 1: "想读", 2: "想看", 3: "想听", 4: "想玩", 5: "读过", 6: "看过", 7: "听过", 8: "玩过", 9: "在读", 10: "在看", 11: "在听", 12: "在玩", 13: "搁置", 14: "抛弃" };
const PROGRESS = { 1: "想看", 2: "看过", 3: "抛弃" };
const clean = (value, max = 240) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
const positiveID = value => Number.isSafeInteger(value) && value > 0;
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000;
function subject(value) {
  if (!value || !positiveID(value.id)) return null;
  const title = clean(value.title) || clean(value.nameCN) || clean(value.name);
  return { id: value.id, title: title || `条目 ${value.id}`, ...(Number.isInteger(value.type) && value.type >= 1 && value.type <= 6 ? { type: value.type } : {}) };
}
function normalize(value) {
  if (!value || value.version !== VERSION || !clean(value.action, 40)) return null;
  const result = { version: VERSION, action: clean(value.action, 40), subjects: [] }, seen = new Set();
  for (const item of Array.isArray(value.subjects) ? value.subjects.slice(0, 100) : []) {
    const s = subject(item);
    if (s && !seen.has(s.id)) { seen.add(s.id); result.subjects.push(s); }
  }
  if (count(value.subjectCount) && value.subjectCount > result.subjects.length) result.subjectCount = value.subjectCount;
  const e = value.episode;
  if (e && positiveID(e.id)) {
    result.episode = { id: e.id, title: clean(e.title) || clean(e.nameCN) || clean(e.name) };
    if (Number.isFinite(e.sort) && e.sort >= 0 && e.sort <= 1000000) result.episode.sort = e.sort;
    if (Number.isInteger(e.type) && e.type >= 0 && e.type <= 6) result.episode.type = e.type;
  }
  if (value.progress && (count(value.progress.episodes) || count(value.progress.volumes))) {
    result.progress = {};
    if (count(value.progress.episodes)) result.progress.episodes = value.progress.episodes;
    if (count(value.progress.volumes)) result.progress.volumes = value.progress.volumes;
  }
  if (Number.isInteger(value.rating) && value.rating >= 1 && value.rating <= 10) result.rating = value.rating;
  for (const field of ["text", "note"]) if (clean(value[field], 1000)) result[field] = clean(value[field], 1000);
  return result;
}
function fromApi(row) {
  const memo = row.memo;
  if (!memo || typeof memo !== "object" || !Number.isInteger(row.type)) return null;
  const d = { version: VERSION, action: "", subjects: [] };
  if (row.cat === 3) {
    d.action = COLLECTION[row.type] || "更新收藏";
    const items = Array.isArray(memo.subject) ? memo.subject : [];
    d.subjects = items.slice(0, 100).map(item => subject(item?.subject)).filter(Boolean);
    d.subjectCount = items.length;
    if (items.length === 1) { d.rating = items[0]?.rate; d.note = items[0]?.comment; }
  } else if (row.cat === 4) {
    const single = memo.progress?.single, batch = memo.progress?.batch;
    d.action = row.type === 0 ? "更新进度" : PROGRESS[row.type] || "更新进度";
    const s = subject(single?.subject || batch?.subject);
    if (s) d.subjects = [s];
    if (single?.episode && (!s || single.episode.subjectID == null || single.episode.subjectID === s.id)) d.episode = single.episode;
    if (batch) d.progress = { episodes: batch.epsUpdate, volumes: batch.volsUpdate };
  } else if (row.cat === 2) {
    d.action = "添加条目"; const s = subject(memo.wiki?.subject); if (s) d.subjects = [s];
  } else if (row.cat === 5) {
    d.action = { 0: "更新签名", 1: "发布吐槽", 2: "修改昵称" }[row.type] || "更新状态";
    d.text = row.type === 0 ? memo.status?.sign : row.type === 1 ? memo.status?.tsukkomi : "";
    if (row.type === 2 && memo.status?.nickname) d.text = `${clean(memo.status.nickname.before)} → ${clean(memo.status.nickname.after)}`;
  } else if (row.cat === 6 || row.cat === 7) {
    d.action = row.cat === 6 ? "发表日志" : "更新目录";
    d.text = (row.cat === 6 ? memo.blog : memo.index)?.title;
  } else if (row.cat === 1) {
    d.action = { 0: "日常活动", 1: "注册 Bangumi", 2: "添加好友", 3: "加入小组", 4: "创建小组", 5: "加入乐园" }[row.type] || "日常活动";
  } else if (row.cat === 8) {
    d.action = row.type === 0 ? "创建人物条目" : "收藏人物";
    d.text = [...(Array.isArray(memo.mono?.characters) ? memo.mono.characters : []), ...(Array.isArray(memo.mono?.persons) ? memo.mono.persons : [])]
      .slice(0, 100).map(item => clean(item?.nameCN) || clean(item?.name)).filter(Boolean).join("、");
  }
  // Unknown or unavailable details must not suppress a valid countable capsule.
  return d.action ? normalize(d) : null;
}
function linkPath(link) {
  try {
    const url = new URL(link.getAttribute("href") || "", "https://bgm.tv");
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password && ["bgm.tv", "bangumi.tv", "chii.in"].includes(url.hostname) ? url.pathname : "";
  } catch { return ""; }
}
function fromWeb(info, cat) {
  if (!info) return null;
  const head = info.cloneNode(true);
  for (const el of head.querySelectorAll(".card, .post_actions, script, style, iframe, object, button, input, textarea")) el.remove();
  const text = clean(head.textContent, 1000);
  if (!text) return null;
  const d = { version: VERSION, action: "", subjects: [], text };
  const all = [...info.querySelectorAll("a[href]")], byID = new Map();
  for (const link of all.filter(a => a.closest(".card .title")).concat(all.filter(a => a.hasAttribute("data-subject-name-cn")), all)) {
    const m = /^\/subject\/(\d+)$/.exec(linkPath(link));
    if (!m) continue;
    const titleNode = link.cloneNode(true); for (const node of titleNode.querySelectorAll("small, img")) node.remove();
    const title = clean(link.getAttribute("data-subject-name-cn")) || clean(titleNode.textContent);
    const id = Number(m[1]); if (title && !byID.has(id)) byID.set(id, { id, title });
  }
  d.subjects = [...byID.values()];
  const action = /^(想[看读听玩]|在[看读听玩]|[看读听玩]过|搁置|抛弃|完成)/.exec(text)?.[1];
  if (cat === 3) { d.action = action || "更新收藏"; delete d.text; }
  else if (cat === 4) {
    d.action = action || "更新进度";
    const episodeLinks = all.filter(a => /^\/subject\/ep\/\d+$/.test(linkPath(a)));
    const link = episodeLinks.length === 1 ? episodeLinks[0] : null;
    if (link) {
      const m = /^(?:ep|sp)\.(\d+(?:\.\d+)?)\s*(.*)$/i.exec(clean(link.textContent));
      d.episode = { id: Number(linkPath(link).split("/").at(-1)), title: m ? m[2] : clean(link.textContent) };
      if (m) { d.episode.sort = Number(m[1]); if (/^sp\./i.test(link.textContent)) d.episode.type = 1; }
      delete d.text;
    }
  } else d.action = { 2: "维基编辑", 5: "更新状态", 6: "发表日志", 7: "更新目录", 8: "人物记录" }[cat] || "活动记录";
  return normalize(d);
}
function episodeLabel(e, mediaType = 2) {
  if (e.sort == null) return "";
  const kind = { 1: "特别篇", 2: "片头曲", 3: "片尾曲", 4: "预告", 5: "MAD", 6: "其他章节" }[e.type];
  return kind ? `${kind} ${e.sort}` : `第 ${e.sort} ${mediaType === 3 ? "曲" : mediaType === 1 ? "话" : "集"}`;
}
function describe(event) {
  const d = normalize(event.detail);
  if (!d) return { summary: "活动详情待补全", secondary: "" };
  const titles = d.subjects.map(s => `《${s.title}》`).join("、") + (d.subjects.length && d.subjectCount ? `等 ${d.subjectCount} 项作品` : "");
  let summary = d.action;
  if (event.cat === 3 && titles) summary = `将${titles}标记为${d.action}`;
  else if (event.cat === 4 && titles) {
    const episode = d.episode ? episodeLabel(d.episode, d.subjects[0]?.type) : "";
    summary = d.progress ? `更新${titles}进度` : `${d.action}${titles}${episode}`;
    if (d.progress) {
      const verb = { 1: "已读", 3: "已听", 4: "已玩" }[d.subjects[0]?.type] || "已看", parts = [];
      if (d.progress.episodes != null) parts.push(`${verb} ${d.progress.episodes} ${d.subjects[0]?.type === 3 ? "曲" : d.subjects[0]?.type === 4 ? "章" : "话"}`);
      if (d.progress.volumes != null) parts.push(`已读 ${d.progress.volumes} 卷`);
      summary += `：${parts.join(" / ")}`;
    }
  } else if (titles) summary += titles;
  const secondary = [d.episode?.title, d.rating ? `评分 ${d.rating} / 10` : "", d.note, d.text].filter(Boolean).join(" · ");
  if (!titles && event.cat === 3) summary += "（作品信息暂不可用）";
  if (!titles && event.cat === 4) summary += "（作品信息暂不可用）";
  return { summary, secondary };
}

module.exports = { VERSION, normalize, fromApi, fromWeb, describe };
