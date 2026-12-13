"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { LibraryError } = require("./core");
const { AtomicJsonFile } = require("./library-store");
const { episodeNumber, revisionNumber, resourceRoot } = require("./download-model");

const VIDEO = new Set([".mkv", ".mp4", ".m4v", ".avi", ".mov", ".webm"]);
const SKIPPED_FOLDERS = /^(?:sps?|specials?|extras?|bonus|menus?|scans?|cds?|ncop|nced)$/i;
const MAX_DEPTH = 3, MAX_FILES = 2000, CACHE_MS = 15000, ROWS_CACHE_MS = 60000, MAX_READS = 2;

const EXTRA_FILE = /(?:^|[^a-z0-9])(?:NC ?OP|NC ?ED|OVA|OAD|OP|ED|SP|PV|CM|Menu|Preview|Trailer|Specials?|Extras?)\d*(?:$|[^a-z0-9])/i;
const isVideo = name => VIDEO.has(path.extname(name).toLowerCase());
const isEpisodeFile = name => isVideo(name) && !EXTRA_FILE.test(path.basename(name, path.extname(name)));
const stem = name => name.slice(0, name.length - path.extname(name).length);

function seriesName(name) {
  const base = stem(name);
  if (fileEpisode(base).number == null) return base.trim();
  const match = /(?:\[|第|\s-\s)\d{1,3}(?:\.\d)?(?:v\d)?(?:END)?(?:\]|\s|集|话|話|$)|S\d{1,2}E\d{1,3}/i.exec(base);
  return (match ? base.slice(0, match.index) : base).replace(/[\s\-_]+$/, "").trim() || base.trim();
}

function fileEpisode(base, folderName = "") {
  const tagged = /S(\d{1,2})E(\d{1,3})/i.exec(base);
  if (tagged) return { season: Number(tagged[1]), number: Number(tagged[2]) };
  const named = /第(\d{1,2})\s*[季期]/.exec(base) || /\bseason\s*(\d{1,2})\b/i.exec(base) ||
    /第(\d{1,2})\s*[季期]/.exec(folderName) || /^(?:season\s*|s)(\d{1,2})$/i.exec(folderName);
  const clean = base.replace(/第\d+\s*[季期部]/g, " ").replace(/\[(?:360|480|540|576|720)\]/g, " ").replace(/(\d{1,3})\s?END\b/i, "$1");
  const raw = /第(\d{1,3})[話话集]/.exec(clean)?.[1] || episodeNumber(clean);
  return { season: named ? Number(named[1]) : null, number: raw === "" ? null : Number(raw) };
}

function fileEntry(folder, name, stat) {
  return { path: path.join(folder, name), name, size: stat.size, mtimeMs: stat.mtimeMs,
    ...fileEpisode(stem(name), path.basename(folder)), revision: Number(revisionNumber(stem(name))) };
}

async function scanFolder(folder, depth = 0, found = []) {
  let entries;
  try { entries = await fs.readdir(folder, { withFileTypes: true }); }
  catch (e) { if (depth && ["EACCES", "EPERM"].includes(e.code)) return found; throw e; }
  for (const entry of entries) {
    if (found.length >= MAX_FILES) break;
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (depth + 1 < MAX_DEPTH && !SKIPPED_FOLDERS.test(entry.name)) await scanFolder(path.join(folder, entry.name), depth + 1, found);
    } else if (entry.isFile() && isEpisodeFile(entry.name)) {
      found.push(fileEntry(folder, entry.name, await fs.stat(path.join(folder, entry.name))));
    }
  }
  return found;
}

async function scanLoose(root, series) {
  const entries = await fs.readdir(root, { withFileTypes: true }), found = [];
  for (const entry of entries) {
    if (entry.isFile() && isEpisodeFile(entry.name) && seriesName(entry.name) === series) {
      found.push(fileEntry(root, entry.name, await fs.stat(path.join(root, entry.name))));
    }
  }
  return found;
}

async function listCandidates(root) {
  let entries;
  try { entries = await fs.readdir(root, { withFileTypes: true }); }
  catch (e) { if (e.code === "ENOENT") return []; throw e; }
  const result = [], loose = new Map();
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      let count = 0;
      try { count = (await scanFolder(path.join(root, entry.name))).length; }
      catch (e) { if (!["EACCES", "EPERM"].includes(e.code)) throw e; }
      if (count) result.push({ folder: entry.name, series: "", label: entry.name, count });
    } else if (entry.isFile() && isEpisodeFile(entry.name)) {
      const series = seriesName(entry.name);
      loose.set(series, (loose.get(series) || 0) + 1);
    }
  }
  for (const [series, count] of loose) result.push({ folder: "", series, label: series, count });
  return result;
}

const normalized = text => String(text || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
function bigrams(text) {
  const set = new Set();
  for (let i = 0; i < text.length - 1; i++) set.add(text.slice(i, i + 2));
  return set;
}
function similarity(a, b) {
  const left = normalized(a), right = normalized(b);
  if (!left || !right) return 0;
  if (left.includes(right) || right.includes(left)) return 1;
  const x = bigrams(left), y = bigrams(right);
  if (!x.size || !y.size) return 0;
  return [...x].filter(item => y.has(item)).length / Math.min(x.size, y.size);
}
function rankCandidates(candidates, titles) {
  return candidates.map(item => ({ ...item, score: Math.max(0, ...titles.map(title => similarity(item.label, title))) }))
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label, "zh-CN"));
}

const NUMBERING = new Set(["auto", "sort", "ep"]);
const rowsAt = (rows, field, number) => rows.filter(row => Number(field === "ep" ? row.episode.ep ?? row.episode.sort : row.episode.sort) === number);
const only = list => list.length === 1 ? list[0] : null;

// 未标季号的文件可能用连续序号（sort）或季内集数（ep）。只有另一种解释最多覆盖一半编号时才整体采用，
// 否则逐个文件处理：唯一候选且没有其他文件争用的章节才关联，其余记为歧义，等待用户指定编号方式。
function numberingField(files, main) {
  if (main.every(row => row.episode.ep == null || Number(row.episode.ep) === Number(row.episode.sort))) return "sort";
  const numbers = [...new Set(files.map(file => file.number))].filter(n => rowsAt(main, "sort", n).length || rowsAt(main, "ep", n).length);
  const bySort = numbers.filter(n => rowsAt(main, "sort", n).length).length, byEp = numbers.filter(n => rowsAt(main, "ep", n).length).length;
  if (bySort > byEp && byEp * 2 <= numbers.length) return "sort";
  if (byEp > bySort && bySort * 2 <= numbers.length) return "ep";
  return null;
}

function matchEpisodes(files, rows, numbering = "auto") {
  const main = rows.filter(row => row.episode.type === 0), specials = rows.filter(row => row.episode.type === 1);
  const result = new Map(), used = new Set();
  if (new Set(files.map(file => file.season).filter(season => season != null)).size > 1) return { files: result, unmatched: files.length, ambiguous: 0, choosable: false };
  const numbered = files.filter(file => file.number != null), plain = numbered.filter(file => file.season == null);
  const field = NUMBERING.has(numbering) && numbering !== "auto" ? numbering : numberingField(plain, main);
  const choices = file => {
    const bySort = rowsAt(main, "sort", file.number), byEp = rowsAt(main, "ep", file.number);
    // 特别篇只在两种解释下都没有本篇时才考虑；用户限定编号方式后，另一种解释命中本篇的文件也不回落到特别篇。
    if (!bySort.length && !byEp.length) return specials.filter(row => Number(row.episode.sort) === file.number);
    if (file.season != null) return byEp.length ? byEp : bySort;
    if (field) return field === "ep" ? byEp : bySort;
    return [...new Map([...bySort, ...byEp].map(row => [row.episode.id, row])).values()];
  };
  const options = new Map(numbered.map(file => [file, choices(file)]));
  const contested = (file, row) => !field && file.season == null &&
    plain.some(other => other.number !== file.number && options.get(other).some(item => item.episode.id === row.episode.id));
  const groups = new Map();
  let ambiguous = 0;
  for (const [file, list] of options) {
    const row = only(list);
    if (!row || contested(file, row)) { if (list.length) ambiguous++; continue; }
    groups.set(row.episode.id, [...(groups.get(row.episode.id) || []), file]);
  }
  const best = list => [...list].sort((a, b) => b.revision - a.revision || b.mtimeMs - a.mtimeMs)[0];
  for (const [id, list] of groups) {
    result.set(id, best(list));
    for (const file of list) used.add(file);
  }
  const choosable = plain.length > 0 && main.some(row => row.episode.ep != null && Number(row.episode.ep) !== Number(row.episode.sort));
  return { files: result, unmatched: files.filter(file => !used.has(file)).length, ambiguous, choosable };
}

function nextEpisode(rows) {
  const main = rows.filter(row => row.episode.type === 0).sort((a, b) => a.episode.sort - b.episode.sort);
  const last = main.reduce((value, row) => row.type === 2 ? row.episode.sort : value, -Infinity);
  return main.find(row => row.type !== 2 && row.episode.sort > last) || null;
}

function validBinding(binding) {
  if (!binding || typeof binding.folder !== "string" || typeof binding.series !== "string") return false;
  if (binding.numbering !== undefined && !NUMBERING.has(binding.numbering)) return false;
  if (!binding.folder) return !!binding.series;
  return !/[\\/\0]/.test(binding.folder) && ![".", ".."].includes(binding.folder);
}
function validate(data) {
  const fine = data?.version === 1 && data.bindings && data.played && typeof data.bindings === "object" && typeof data.played === "object" &&
    Object.values(data.bindings).every(validBinding) && Object.values(data.played).every(Number.isSafeInteger);
  if (!fine) throw new LibraryError("本地播放数据格式不正确，已保留原文件");
  return data;
}

class Playback {
  constructor(plugin, file, { Modal, openPath = target => require("electron").shell.openPath(target), io = new AtomicJsonFile(file) } = {}) {
    Object.assign(this, { plugin, Modal, openPath, io });
    this.data = { version: 1, bindings: {}, played: {} };
    this.raw = null; this.scans = new Map(); this.rows = new Map(); this.reads = 0; this.waiting = []; this.writes = Promise.resolve();
  }
  get root() { return resourceRoot(this.plugin.settings); }
  async load() {
    this.raw = await this.io.read();
    if (this.raw === null) return;
    try { this.data = validate(JSON.parse(this.raw)); }
    catch (e) { throw e instanceof LibraryError ? e : new LibraryError("本地播放数据无法解析，已保留原文件"); }
  }
  save(change) {
    const task = this.writes.then(async () => {
      const next = JSON.parse(JSON.stringify(this.data));
      change(next);
      const text = JSON.stringify(validate(next), null, 2) + "\n";
      await this.io.write(text, this.raw);
      this.data = next; this.raw = text;
    });
    this.writes = task.catch(() => {});
    return task;
  }
  binding(id) { return this.data.bindings[id] || null; }
  async bind(id, candidate) {
    await this.save(data => {
      const old = data.bindings[id], same = old?.folder === candidate.folder && old?.series === candidate.series;
      data.bindings[id] = { folder: candidate.folder, series: candidate.series, ...(same && old.numbering ? { numbering: old.numbering } : {}) };
      delete data.played[id];
    });
    this.invalidate(id);
  }
  numbering(id) { return this.binding(id)?.numbering || "auto"; }
  async setNumbering(id, numbering) {
    if (!NUMBERING.has(numbering) || !this.binding(id)) throw new LibraryError("编号方式无效");
    await this.save(data => { if (numbering === "auto") delete data.bindings[id].numbering; else data.bindings[id].numbering = numbering; });
    this.invalidate(id);
  }
  candidates() { return listCandidates(this.root); }
  invalidate(id) { this.scans.delete(id); this.rows.delete(id); this.generation = (this.generation || 0) + 1; }
  async files(id) {
    const binding = this.binding(id);
    if (!binding) return null;
    const cached = this.scans.get(id), root = this.root, key = JSON.stringify([root, binding.folder, binding.series]);
    if (cached?.key === key && Date.now() - cached.at < CACHE_MS) return cached.value;
    let value;
    try { value = { missing: false, files: binding.folder ? await scanFolder(path.join(root, binding.folder)) : await scanLoose(root, binding.series) }; }
    catch (e) { if (e.code !== "ENOENT") throw e; value = { missing: true, files: [] }; }
    this.scans.set(id, { at: Date.now(), key, value });
    return value;
  }
  async slot() {
    if (this.reads < MAX_READS) { this.reads++; return; }
    await new Promise(resolve => this.waiting.push(resolve));
  }
  release() {
    const next = this.waiting.shift();
    if (next) next(); else this.reads--;
  }
  async episodes(id, version) {
    const cached = this.rows.get(id);
    if (cached?.version === version && Date.now() - cached.at < ROWS_CACHE_MS) return cached.value;
    await this.slot();
    try {
      const generation = this.generation;
      const client = await this.plugin.clientForWrite(), value = await client.episodes(id);
      if (generation === this.generation) this.rows.set(id, { version, value, at: Date.now() });
      return value;
    } finally { this.release(); }
  }
  async cardState(fm) {
    const id = fm.bgm_id, scan = await this.files(id);
    if (!scan?.files.length) return null;
    const rows = await this.episodes(id, fm.collection_updated_at), { files } = matchEpisodes(scan.files, rows, this.numbering(id));
    const next = nextEpisode(rows);
    if (!next || !files.has(next.episode.id)) return null;
    const mode = this.data.played[id] === next.episode.id ? "played" : "next";
    return { mode, episodeId: next.episode.id, sort: next.episode.sort, expected: next.type };
  }
  async detailState(id, rows) {
    const binding = this.binding(id);
    if (!binding) return { binding: null };
    const scan = await this.files(id), matched = matchEpisodes(scan.files, rows, this.numbering(id));
    return { binding, label: binding.folder || binding.series, missing: scan.missing, count: scan.files.length,
      unmatched: matched.unmatched, ambiguous: matched.ambiguous, choosable: matched.choosable, numbering: this.numbering(id), files: matched.files };
  }
  async openFile(file) {
    try {
            const root = await fs.realpath(this.root), real = await fs.realpath(file);
      const relative = path.relative(root, real);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !isVideo(real)) throw new Error("OUTSIDE");
      if (!(await fs.stat(real)).isFile() || await this.openPath(real)) throw new Error("OPEN_FAILED");
    } catch { throw new LibraryError("无法打开视频，请检查文件和系统默认播放器"); }
  }
  async play(fm, episodeId) {
    const id = fm.bgm_id, scan = await this.files(id);
    const rows = await this.episodes(id, fm.collection_updated_at), file = scan && matchEpisodes(scan.files, rows, this.numbering(id)).files.get(episodeId);
    if (!file) { this.invalidate(id); throw new LibraryError("找不到这一集的本地文件，请刷新后重试"); }
    await this.openFile(file.path);
    if (nextEpisode(rows)?.episode.id === episodeId) await this.save(data => { data.played[id] = episodeId; });
  }
  async clearPlayed(id) {
    if (this.data.played[id] != null) await this.save(data => { delete data.played[id]; });
  }
}

module.exports = { Playback, scanFolder, scanLoose, listCandidates, rankCandidates, matchEpisodes, nextEpisode, seriesName, validate };
