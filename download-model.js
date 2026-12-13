"use strict";
const path = require("node:path"),
  crypto = require("node:crypto"),
  fs = require("node:fs/promises");
const { LibraryError, safeName } = require("./core");
const clone = value => JSON.parse(JSON.stringify(value));
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
function publicationDate(value) {
  if (typeof value !== "string" || value.length > 100) return null;
  const text = value.trim(),
    m = /^(\d{4})[-/](\d{2})[-/](\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(
      text
    );
  if (m) {
    const [y, mo, d, h, mi, s] = m.slice(1, 7).map(v => Number(v || 0)),
      date = new Date(Date.UTC(y, mo - 1, d));
    if (
      date.getUTCFullYear() !== y ||
      date.getUTCMonth() !== mo - 1 ||
      date.getUTCDate() !== d ||
      h > 23 ||
      mi > 59 ||
      s > 59
    )
      return null;
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || "00"}.${(m[7] || "").padEnd(3, "0").slice(0, 3)}${m[8] || "+08:00"}`,
      time = Date.parse(iso);
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  }
  if (!/(?:GMT|UTC|[+-]\d{4})\s*$/.test(text)) return null;
  const time = Date.parse(text);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
function publicUrl(value, kind) {
  let u;
  try {
    u = new URL(value, "https://mikanani.me");
  } catch {
    throw new LibraryError("资源地址无效");
  }
  const pattern =
    kind === "episode"
      ? /^\/Home\/Episode\/[a-f0-9]{40}$/i
      : kind === "work"
        ? /^\/Home\/Bangumi\/\d+$/
        : /^\/Download\/(?:\d+\/)?[a-f0-9]{40}\.torrent$/i;
  if (
    u.protocol !== "https:" ||
    u.hostname !== "mikanani.me" ||
    u.username ||
    u.password ||
    u.search ||
    !pattern.test(u.pathname)
  )
    throw new LibraryError("资源地址不属于支持的公开资源路径");
  u.hash = "";
  return u.href;
}
function episodeNumber(title) {
  return (
    /(?:\[|第|\s-\s)(\d{1,3}(?:\.\d)?)(?:v\d)?(?:\]|\s|集|话|$)/i.exec(title)?.[1] ||
    /S\d{1,2}E(\d{1,3})/i.exec(title)?.[1] ||
    ""
  );
}
function revisionNumber(title) {
  return /(?:\b|\d)V(\d+)\b/i.exec(title)?.[1] || "1";
}
function resourceRoot(settings) {
  return settings.resourceFolder || path.join(settings.downloadRoot, "Downloads");
}
function resource(value) {
  const publishedAt = publicationDate(value.publishedAt),
    { publishedAt: ignoredDate, ...fields } = value;
  const downloadUrl = publicUrl(value.downloadUrl, "torrent"),
    id = /([a-f0-9]{40})\.torrent$/i.exec(downloadUrl)[1].toLowerCase();
  const title = String(value.title || "").trim();
  if (!title || title.length > 2000) throw new LibraryError("资源标题异常");
  const episode = episodeNumber(title);
  const group = /^(?:\[|【)([^\]】]{1,100})(?:\]|】)/.exec(title)?.[1] || "未识别发布组";
  return {
    ...fields,
    ...(publishedAt ? { publishedAt, publicationSource: value.publicationSource || "rss" } : {}),
    id,
    title,
    downloadUrl,
    episodePage: publicUrl(value.episodePage || `/Home/Episode/${id}`, "episode"),
    episode,
    group,
    revision: revisionNumber(title),
    workId: value.workId || null,
    workName: value.workName || ""
  };
}
function parseRss(doc) {
  if (doc.querySelector("parsererror") || !doc.querySelector("rss > channel"))
    throw new LibraryError("订阅源不是有效的RSS，已保留原资源目录");
  return [...doc.querySelectorAll("rss > channel > item")].map(item =>
    resource({
      title: item.querySelector("title")?.textContent,
      downloadUrl: item.querySelector("enclosure")?.getAttribute("url"),
      episodePage: item.querySelector("link")?.textContent?.trim(),
      publishedAt: item.querySelector("pubDate")?.textContent,
      publicationSource: "rss",
      fromRss: true
    })
  );
}
function parseEpisode(doc) {
  const link = [...doc.querySelectorAll('a[href*="/Home/Bangumi/"]')].find(a =>
    /\/Home\/Bangumi\/\d+/.test(a.getAttribute("href"))
  );
  if (!link) throw new LibraryError("资源对应作品尚未识别，请稍后刷新");
  const workId = /\/Home\/Bangumi\/(\d+)/.exec(link.getAttribute("href"))[1];
  return { workId, workName: link.textContent.trim() || `作品 ${workId}` };
}
function parseBangumiId(doc) {
  for (const a of doc.querySelectorAll('a[href*="/subject/"]')) {
    const m = /^https?:\/\/(?:bgm\.tv|bangumi\.tv|chii\.in)\/subject\/(\d{1,9})\/?$/.exec(a.getAttribute("href") || "");
    if (m) return Number(m[1]);
  }
  return null;
}
function parseWork(doc, work) {
  const result = [];
  for (const row of doc.querySelectorAll("tr")) {
    const a = row.querySelector('a[href*="/Home/Episode/"]'),
      download = row.querySelector('a[href*="/Download/"]');
    if (!a || !download) continue;
    const date = [...(row.querySelectorAll?.("td") || [])]
      .map(td => td.textContent.trim())
      .find(text => /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/.test(text));
    try {
      result.push(
        resource({
          title: a.textContent,
          episodePage: a.getAttribute("href"),
          downloadUrl: download.getAttribute("href"),
          workId: work.id,
          workName: work.name,
          publishedAt: date,
          publicationSource: "work-page"
        })
      );
    } catch {}
  }
  if (!result.length) throw new LibraryError("作品资源列表暂不可用，已保留上次资源目录");
  return result;
}
function empty() {
  return { version: 1, works: {}, resources: {}, ledger: {}, updatedAt: null };
}
function validate(data) {
  if (
    data?.version !== 1 ||
    ![data.works, data.resources, data.ledger].every(v => v && typeof v === "object" && !Array.isArray(v))
  )
    throw new LibraryError("下载管理数据格式异常，已保留原文件");
  for (const [id, r] of Object.entries(data.resources))
    if (resource(r).id !== id) throw new LibraryError("下载资源标识异常");
  for (const w of Object.values(data.works))
    if (typeof w.name !== "string" || typeof w.rules?.enabled !== "boolean") throw new LibraryError("下载规则格式异常");
  return data;
}
class Store {
  constructor(file) {
    this.file = file;
    this.data = empty();
    this.raw = null;
    this.pending = Promise.resolve();
  }
  async load() {
    try {
      this.raw = await fs.readFile(this.file, "utf8");
      this.data = validate(JSON.parse(this.raw));
    } catch (e) {
      if (e.code !== "ENOENT") throw new LibraryError("下载管理数据无法读取，请检查后重载；原文件未覆盖");
    }
    return this.data;
  }
  update(change) {
    const task = this.pending.then(async () => {
      const next = clone(this.data);
      await change(next);
      next.updatedAt = new Date().toISOString();
      validate(next);
      let raw = null;
      try {
        raw = await fs.readFile(this.file, "utf8");
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      if (raw !== this.raw) throw new LibraryError("下载管理数据被其他程序修改，请重载后重试");
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const temporary = this.file + "." + crypto.randomUUID() + ".tmp";
      const text = JSON.stringify(next, null, 2) + "\n";
      await fs.writeFile(temporary, text, { flag: "wx" });
      try {
        await fs.rename(temporary, this.file);
      } catch (e) {
        await fs.unlink(temporary).catch(() => {});
        throw e;
      }
      this.raw = text;
      this.data = next;
      return next;
    });
    this.pending = task.catch(() => {});
    return task;
  }
}
// 下载目录名一律按 Windows 规则校验：同一个库会在 Windows 和 macOS 之间使用。
const MAX_FOLDER = 120,
  FOLDER_SOURCES = ["auto", "pending", "confirmed", "custom"];
function folderIssue(name) {
  if (typeof name !== "string" || !name) return "名称为空";
  if (/[\\/]/.test(name)) return `含有“${/[\\/]/.exec(name)[0]}”（路径分隔符）`;
  const bad = /[:*?"<>|]/.exec(name);
  if (bad) return `含有“${bad[0]}”（Windows 不允许的字符）`;
  if (/[\u0000-\u001f]/.test(name)) return "含有控制字符";
  if (name !== name.trim()) return "首尾有空白";
  if (/[. ]$/.test(name)) return "以点或空格结尾";
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) return "是 Windows 保留名称";
  if (name === "." || name === "..") return "是保留名称";
  if ([...name].length > MAX_FOLDER) return `超过 ${MAX_FOLDER} 个字符`;
  return "";
}
const folderKey = folder => path.resolve(folder).normalize("NFC").toLowerCase();
function folderConflict(folder, work, works) {
  const key = folderKey(folder);
  for (const other of Object.values(works || {})) {
    if (other.id === work.id || other.rules?.folderSource === "pending" || !other.rules?.folder) continue;
    if (folderKey(other.rules.folder) !== key) continue;
    const same = work.rules.bangumiId && other.rules.bangumiId === work.rules.bangumiId && (other.rules.group || "") === (work.rules.group || "");
    if (!same) return `与“${other.name}”的下载目录重名`;
  }
  return "";
}
// 自动名称：[字幕组] Bangumi中文名。任一部分无法确定或名称不能直接作为单层目录时返回原因，不替换字符。
function autoFolder(work, { title, root, works }) {
  const group = work.rules.group;
  if (!group) return { name: "", issue: "请先选定发布组" };
  if (!work.rules.bangumiId) return { name: "", issue: "尚未识别对应的 Bangumi 条目" };
  if (typeof title !== "string" || !title.trim()) return { name: "", issue: "未取得 Bangumi 中文名" };
  const name = `[${group}] ${title}`,
    issue = folderIssue(name) || folderConflict(path.join(root, name), work, works);
  return { name, issue };
}
function namedFolder(work, name, { root, works }) {
  const issue = folderIssue(name) || folderConflict(path.join(root, name), work, works);
  if (issue) throw new LibraryError(`文件夹名称${issue}`);
  return path.join(root, name);
}
// bangumiId、folderSource、folderIssue 及非自定义目录由引擎维护；保存草稿时以已存值为准，只有用户改成自定义路径时才采用草稿目录。
const sourceOf = rules => rules.folderSource || "custom";
function mergeFolderFields(draft, stored) {
  const next = { ...draft };
  for (const key of ["bangumiId", "folderSource", "folderIssue", "folderCandidate"]) delete next[key];
  if (stored.bangumiId !== undefined) next.bangumiId = stored.bangumiId;
  if (sourceOf(draft) === "custom") {
    if (stored.folderSource !== undefined) next.folderSource = "custom";
  } else {
    next.folder = stored.folder;
    if (stored.folderSource !== undefined) next.folderSource = stored.folderSource;
    if (stored.folderIssue !== undefined) next.folderIssue = stored.folderIssue;
    if (stored.folderCandidate !== undefined) next.folderCandidate = stored.folderCandidate;
  }
  return next;
}
// 用于判断草稿是否有用户改动：忽略引擎维护的目录字段。
function userRules(rules) {
  const next = { ...rules };
  for (const key of ["bangumiId", "folderIssue", "folderCandidate"]) delete next[key];
  if (sourceOf(rules) !== "custom") { delete next.folder; delete next.folderSource; }
  else delete next.folderSource;
  return next;
}
function folderName(work, group = "") {
  const prefix = group && group !== "未识别发布组" ? `[${group}] ` : "";
  let name =
    (prefix + String(work.name || "未命名"))
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
      .trim()
      .slice(0, 200)
      .replace(/[. ]+$/, "") || "未命名";
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = "_" + name;
  return safeLeaf(name);
}
function defaults(work, root, group = "") {
  return {
    enabled: false,
    folder: path.join(root, folderName(work, group)),
    folderSource: "pending",
    folderIssue: "尚未识别对应的 Bangumi 条目",
    nameTemplate: "",
    group: "",
    include: "",
    exclude: "",
    overrides: {}
  };
}
function combined(old, item) {
  const next = {
    ...old,
    ...item,
    workId: item.workId || old.workId || null,
    workName: item.workName || old.workName || ""
  };
  if (old.publishedAt && old.publicationSource === "rss" && item.publicationSource !== "rss") {
    next.publishedAt = old.publishedAt;
    next.publicationSource = old.publicationSource;
  }
  return next;
}
function changedItems(data, items) {
  return items.filter(item => {
    const old = data.resources[item.id];
    if (!old) return true;
    const next = combined(old, item);
    return Object.keys(next).some(
      key => !["firstSeen", "lastSeen"].includes(key) && JSON.stringify(next[key]) !== JSON.stringify(old[key])
    );
  });
}
function merge(data, items, root) {
  const now = new Date().toISOString();
  for (const item of items) {
    const old = data.resources[item.id] || {};
    data.resources[item.id] = { ...combined(old, item), firstSeen: old.firstSeen || now, lastSeen: now };
    const r = data.resources[item.id];
    if (r.workId && !data.works[r.workId]) {
      const w = { id: r.workId, name: r.workName || r.title };
      data.works[w.id] = {
        ...w,
        rules: { ...defaults(w, root, r.group), group: r.group === "未识别发布组" ? "" : r.group }
      };
    }
  }
}
function safeLeaf(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 255 ||
    value !== value.trim() ||
    /[\\/:*?"<>|\u0000-\u001f]/.test(value) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value) ||
    /[. ]$/.test(value) ||
    value === "." ||
    value === ".."
  )
    throw new LibraryError("文件名包含无效字符或保留名称");
  return value;
}
function validateRules(rules) {
  if (typeof rules.enabled !== "boolean" || !path.isAbsolute(rules.folder) || /\r|\n|\0/.test(rules.folder))
    throw new LibraryError("请选择有效的绝对保存目录");
  if (rules.folderSource !== undefined && !FOLDER_SOURCES.includes(rules.folderSource)) throw new LibraryError("下载目录状态无效");
  if (["auto", "confirmed"].includes(rules.folderSource) && folderIssue(path.basename(rules.folder)))
    throw new LibraryError(`下载目录名称${folderIssue(path.basename(rules.folder))}`);
  if (rules.bangumiId !== undefined && (!Number.isSafeInteger(rules.bangumiId) || rules.bangumiId <= 0))
    throw new LibraryError("Bangumi 条目编号无效");
  if (!rules.overrides || typeof rules.overrides !== "object") throw new LibraryError("资源覆盖规则无效");
  for (const o of Object.values(rules.overrides)) {
    if (o.folder && (!path.isAbsolute(o.folder) || /[\r\n\0]/.test(o.folder)))
      throw new LibraryError("资源保存目录必须是有效绝对路径");
    if (o.name) safeLeaf(o.name);
  }
  if (rules.nameTemplate) {
    const rest = rules.nameTemplate.replace(/\{(?:作品名|集数|发布组)\}/g, "");
    if (/[{}]/.test(rest)) throw new LibraryError("命名模板仅支持{作品名}、{集数}、{发布组}");
    safeLeaf(rules.nameTemplate.replace(/\{[^}]+\}/g, "x"));
  }
  return rules;
}
function matchesFilters(resource, rules) {
  const hay = resource.title.toLowerCase();
  return (
    (!rules.group || resource.group === rules.group) &&
    !String(rules.include || "")
      .split(/\s+/)
      .filter(Boolean)
      .some(s => !hay.includes(s.toLowerCase())) &&
    !String(rules.exclude || "")
      .split(/\s+/)
      .filter(Boolean)
      .some(s => hay.includes(s.toLowerCase()))
  );
}
function choices(data, work) {
  const rules = work.rules,
    items = Object.values(data.resources).filter(r => r.workId === work.id),
    rows = items.map(r => {
      const o = rules.overrides[r.id] || {};
      let reason = "eligible";
      if (!matchesFilters(r, rules)) reason = "filtered";
      else if (o.ignore) reason = "ignored";
      else if (!rules.enabled) reason = "disabled";
      else if (rules.folderSource === "pending") reason = "naming";
      else if (!r.episode && o.selected !== true) reason = "ambiguous";
      return {
        resource: r,
        reason,
        override: o,
        folder: o.folder || rules.folder,
        name:
          o.name ||
          (rules.nameTemplate
            ? rules.nameTemplate
                .replace(/\{作品名\}/g, safeName(work.name))
                .replace(/\{集数\}/g, r.episode || "未知")
                .replace(/\{发布组\}/g, safeName(r.group))
            : "")
      };
    });
  const groups = new Map();
  for (const row of rows)
    if (row.reason === "eligible" && row.resource.episode) {
      const key = row.resource.episode;
      const arr = groups.get(key) || [];
      arr.push(row);
      groups.set(key, arr);
    }
  for (const arr of groups.values())
    if (arr.length > 1) {
      const selected = arr.filter(r => r.override.selected === true);
      for (const row of arr)
        if (selected.length === 1 && row !== selected[0]) row.reason = "filtered";
        else if (selected.length !== 1) row.reason = "ambiguous";
    }
  return rows;
}
function torrentManifest(buffer) {
  let pos = 0,
    infoStart,
    infoEnd,
    nodes = 0;
  function read(depth = 0) {
    if (depth > 50 || ++nodes > 200000 || pos >= buffer.length) throw new LibraryError("种子元数据无效");
    const start = pos,
      c = String.fromCharCode(buffer[pos++]);
    if (c === "i") {
      const end = buffer.indexOf(101, pos),
        text = buffer.subarray(pos, end).toString();
      if (end < 0 || !/^(-?\d+)$/.test(text) || !Number.isSafeInteger(+text)) throw new LibraryError("种子整数无效");
      pos = end + 1;
      return +text;
    }
    if (c === "l" || c === "d") {
      const out = c === "l" ? [] : Object.create(null);
      while (buffer[pos] !== 101) {
        if (c === "l") out.push(read(depth + 1));
        else {
          const key = read(depth + 1);
          if (!Buffer.isBuffer(key)) throw new LibraryError("种子键无效");
          const name = key.toString("utf8");
          const begin = pos;
          out[name] = read(depth + 1);
          if (depth === 0 && name === "info") {
            infoStart = begin;
            infoEnd = pos;
          }
        }
      }
      pos++;
      return out;
    }
    if (/\d/.test(c)) {
      pos = start;
      const colon = buffer.indexOf(58, pos),
        text = buffer.subarray(pos, colon).toString();
      if (colon < 0 || !/^\d{1,8}$/.test(text)) throw new LibraryError("种子字符串无效");
      const len = +text;
      pos = colon + 1 + len;
      if (pos > buffer.length) throw new LibraryError("种子数据截断");
      return buffer.subarray(colon + 1, pos);
    }
    throw new LibraryError("种子编码无效");
  }
  const meta = read();
  if (pos !== buffer.length || !meta.info || infoStart == null || !Buffer.isBuffer(meta.info.pieces))
    throw new LibraryError("当前仅支持包含v1信息的种子，请选择其他资源版本");
  const info = meta.info,
    name = (info["name.utf-8"] || info.name)?.toString("utf8");
  safeLeaf(name);
  const entries = info.files
    ? info.files.map(f => ({
        name: [name, ...(f["path.utf-8"] || f.path).map(p => safeLeaf(p.toString("utf8")))].join("/"),
        size: f.length
      }))
    : [{ name, size: info.length }];
  if (!entries.length || entries.some(f => !Number.isSafeInteger(f.size) || f.size < 0))
    throw new LibraryError("种子文件清单无效");
  return {
    hash: crypto.createHash("sha1").update(buffer.subarray(infoStart, infoEnd)).digest("hex"),
    files: entries,
    multi: !!info.files
  };
}
function targetFiles(manifest, name) {
  if (!name) return manifest.files;
  safeLeaf(name);
  if (manifest.multi) return manifest.files.map(f => ({ ...f, name: [name, ...f.name.split("/").slice(1)].join("/") }));
  const extension = path.extname(manifest.files[0].name);
  if (path.extname(name) && path.extname(name).toLowerCase() !== extension.toLowerCase())
    throw new LibraryError("自定义文件名需要保留原扩展名，也可省略扩展名");
  const leaf = path.extname(name) ? name : name + extension;
  safeLeaf(leaf);
  return [{ ...manifest.files[0], name: leaf }];
}
async function fileProof(folder, files) {
  const proof = [];
  for (const f of files) {
    const target = path.resolve(folder, ...f.name.split("/"));
    const relative = path.relative(path.resolve(folder), target);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new LibraryError("资源文件路径越界");
    let stat;
    try {
      stat = await fs.lstat(target);
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== f.size) return null;
    proof.push({ path: target, size: stat.size, mtimeMs: stat.mtimeMs });
  }
  return proof;
}
module.exports = {
  Store,
  empty,
  episodeNumber,
  revisionNumber,
  resourceRoot,
  resource,
  parseRss,
  parseEpisode,
  parseWork,
  merge,
  combined,
  changedItems,
  publicationDate,
  defaults,
  folderName,
  folderIssue,
  folderConflict,
  mergeFolderFields,
  userRules,
  autoFolder,
  namedFolder,
  parseBangumiId,
  MAX_FOLDER,
  choices,
  matchesFilters,
  validateRules,
  torrentManifest,
  targetFiles,
  fileProof,
  samePath,
  publicUrl
};
