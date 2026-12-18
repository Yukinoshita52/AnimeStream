"use strict";

const http = require("node:http");
const https = require("node:https");
const BangumiPolicy = require("./bangumi-policy");

const STATUS = { 1: "想看", 2: "已看", 3: "在看", 4: "搁置", 5: "抛弃" };
const MEDIA_TYPES = {
  1: { id: 1, key: "book", label: "书籍", folder: "Books", progress: "book", verb: "读", done: "读过", statuses: ["想读", "读过", "在读", "搁置", "抛弃"] },
  2: { id: 2, key: "anime", label: "动画", folder: "Anime", progress: "episodes", verb: "看", done: "看过", statuses: ["想看", "已看", "在看", "搁置", "抛弃"] },
  3: { id: 3, key: "music", label: "音乐", folder: "Music", progress: "episodes", verb: "听", done: "听过", statuses: ["想听", "听过", "在听", "搁置", "抛弃"] },
  4: { id: 4, key: "game", label: "游戏", folder: "Games", progress: "status", verb: "玩", done: "玩过", statuses: ["想玩", "玩过", "在玩", "搁置", "抛弃"] },
  6: { id: 6, key: "real", label: "三次元", folder: "Real", progress: "episodes", verb: "看", done: "看过", statuses: ["想看", "已看", "在看", "搁置", "抛弃"] }
};
const TYPES = Object.fromEntries(Object.values(MEDIA_TYPES).flatMap(meta => meta.statuses.map((label, i) => [label, i + 1])));
const BOOK_FIELDS = { chapters_read: "ep_status", volumes_read: "vol_status" };

class LibraryError extends Error {}

function mediaInfo(value = 2) {
  const id = typeof value === "number" ? value : value.subject_type ?? value.subject?.type ??
    Object.values(MEDIA_TYPES).find(meta => meta.key === value.media_type)?.id ?? 2;
  const meta = MEDIA_TYPES[id];
  if (!meta) throw new LibraryError("未知 Bangumi 媒体类型，请更新插件");
  return meta;
}

function statusLabel(status) { return status === "已看" ? "看过" : status; }
function syncFields(value) { return mediaInfo(value).id === 1 ? ["status", "score", ...Object.keys(BOOK_FIELDS)] : ["status", "score"]; }
function validCount(value) { return Number.isInteger(value) && value >= 0 && value <= 4294967295; }
function progressText(fm) {
  const meta = mediaInfo(fm);
  if (meta.progress === "book") return `已读 ${fm.chapters_read || 0} / ${fm.episodes_total || "?"} 话 · ${fm.volumes_read || 0} / ${fm.volumes_total || "?"} 卷`;
  if (meta.progress === "status") return statusLabel(fm.status || meta.statuses[0]);
  return `已${meta.verb} ${fm.watched_episodes || 0} / ${fm.episodes_total || "?"} ${meta.id === 3 ? "曲" : "话"}`;
}

function webUrl(value, label = "地址") {
  let url;
  try { url = new URL(value); } catch { throw new LibraryError(`${label}必须是完整 HTTP(S) 地址`); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new LibraryError(`${label}不支持此协议、内嵌密码或片段`);
  }
  return url;
}

function transport({ url, method = "GET", headers = {}, body, timeout = 30000 }) {
  return new Promise((resolve, reject) => {
    const target = webUrl(url);
    if (BangumiPolicy.blocks({ url, method })) throw Object.assign(new LibraryError(BangumiPolicy.MESSAGE), { diagnosticCode: BangumiPolicy.CODE });
    const req = (target.protocol === "https:" ? https : http).request(target, {
      method, headers: { ...headers, ...(body ? { "Content-Length": Buffer.byteLength(body) } : {}) }
    }, res => {
      const parts = [];
      let size = 0;
      res.on("data", part => {
        size += part.length;
        if (size > 8 * 1024 * 1024) req.destroy(new LibraryError("响应超过 8 MiB，已停止"));
        else parts.push(part);
      });
      res.on("end", () => resolve({
        status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString("utf8")
      }));
      res.on("error", () => reject(new LibraryError("响应读取失败")));
    });
    // 不跟随重定向，避免把 Authorization 或 Cookie 送往另一个站点。
    const timer = setTimeout(() => req.destroy(new LibraryError("请求超过 30 秒")), timeout);
    req.on("close", () => clearTimeout(timer));
    req.on("error", e => reject(e instanceof LibraryError ? e : new LibraryError("网络连接失败，请检查地址与服务")));
    if (body) req.write(body);
    req.end();
  });
}

function jsonResponse(res, service) {
  if (res.status === 429) throw new LibraryError(`${service} 请求过于频繁，请稍后重试`);
  if (res.status < 200 || res.status >= 300) {
    throw new LibraryError(`${service} 返回 HTTP ${res.status}；请检查授权或服务状态`);
  }
  if (!res.text) return null;
  try { return JSON.parse(res.text); } catch { throw new LibraryError(`${service} 返回的不是有效 JSON`); }
}

async function pageAll(fetchPage, identify) {
  const result = [], seen = new Set();
  for (let offset = 0, page = 0; page < 1000; page++) {
    const data = await fetchPage(offset);
    if (!data || !Array.isArray(data.data) || !Number.isInteger(data.total) || data.total < 0) {
      throw new LibraryError("分页响应格式错误");
    }
    if (!data.data.length) {
      if (offset < data.total) throw new LibraryError("分页中断，请重新同步");
      return result;
    }
    for (const item of data.data) {
      const id = identify(item);
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) {
        throw new LibraryError("分页出现重复或无效条目，请重新同步");
      }
      seen.add(id);
      result.push(item);
    }
    offset += data.data.length;
    if (offset >= data.total) return result;
  }
  throw new LibraryError("分页超过安全上限");
}

class BangumiClient {
  constructor(username, token = "", send = transport) {
    this.username = String(username || "").trim();
    this.token = token;
    this.send = send;
    if (!this.username) throw new LibraryError("请先填写 Bangumi 用户名");
  }
  async request(path, method = "GET", body) {
    if (BangumiPolicy.blocks({ url: `https://api.bgm.tv/v0${path}`, method })) throw Object.assign(new LibraryError(BangumiPolicy.MESSAGE), { diagnosticCode: BangumiPolicy.CODE });
    return jsonResponse(await this.send({
      url: `https://api.bgm.tv/v0${path}`, method,
      headers: {
        "User-Agent": "AnimeStream/2.0.0 (Obsidian Desktop)",
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    }), "Bangumi");
  }
  async verifyIdentity() {
    if (!this.token) throw new LibraryError("双向同步与剧集进度需要 Bangumi Token，请在插件设置中选择钥匙串密钥");
    const me = await this.request("/me");
    if (String(me.id) !== this.username && me.username !== this.username) {
      throw new LibraryError("Token 所属账号与设置中的 Bangumi 用户名不一致，已停止");
    }
    return me;
  }
  collections() {
    return pageAll(offset => this.request(
      `/users/${encodeURIComponent(this.username)}/collections?limit=100&offset=${offset}`
    ), item => item.subject_id);
  }
  collection(id) { return this.request(`/users/${encodeURIComponent(this.username)}/collections/${id}`); }
  episodes(id) {
    return pageAll(offset => this.request(
      `/users/-/collections/${id}/episodes?limit=100&offset=${offset}`
    ), item => item.episode?.id);
  }
  async cancelWebEpisode(id) {
    // V0 can confirm removal while the classic site's progress remains stale.
    // The legacy single-episode remove route also refreshes that site's progress.
    try {
      const result = jsonResponse(await this.send({
        url: `https://api.bgm.tv/ep/${id}/status/remove`, method: "POST",
        headers: { "User-Agent": "AnimeStream/2.0.0 (Obsidian Desktop)",
          Authorization: `Bearer ${this.token}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: ""
      }), "Bangumi 网页进度");
      if (result?.code !== 200) throw new LibraryError("网页进度未确认");
    } catch {
      throw new LibraryError("Bangumi API 已接受章节撤销，但网页进度同步未完成。请刷新核对后再重试。");
    }
  }
  async write(id, plan) {
    for (const type of [0, 1, 2, 3]) {
      const ids = plan.episodeChanges.filter(e => e.type === type).map(e => e.id);
      for (let i = 0; i < ids.length; i += 100) {
        await this.request(`/users/-/collections/${id}/episodes`, "PATCH", {
          episode_id: ids.slice(i, i + 100), type
        });
        if (type === 0) for (const episodeId of ids.slice(i, i + 100)) await this.cancelWebEpisode(episodeId);
      }
    }
    if (Object.keys(plan.patch).length) {
      await this.request(`/users/-/collections/${id}`, "PATCH", plan.patch);
    }
  }
}

function snapshot(collection, episodes) {
  if (!STATUS[collection.type] || !Number.isInteger(collection.rate)) {
    throw new LibraryError("Bangumi 收藏状态或评分无效");
  }
  const meta = mediaInfo(collection);
  const value = { subject_type: meta.id, status: meta.statuses[collection.type - 1], score: collection.rate };
  if (meta.progress === "book") {
    for (const [field, apiField] of Object.entries(BOOK_FIELDS)) {
      if (!validCount(collection[apiField])) throw new LibraryError("Bangumi 书籍进度无效");
      value[field] = collection[apiField];
    }
  }
  if (meta.progress === "episodes" && episodes) {
    value.episodes = Object.fromEntries(episodes.map(row => {
      if (![0, 1, 2, 3].includes(row.type)) throw new LibraryError("未知剧集状态");
      return [row.episode.id, row.type];
    }));
  }
  return value;
}

function watchedIds(episodes = {}) {
  return Object.entries(episodes).filter(([, type]) => type === 2).map(([id]) => Number(id)).sort((a, b) => a - b);
}

function planSync(local, base, remote) {
  const plan = { patch: {}, episodeChanges: [], conflicts: [], merged: { ...remote } };
  if (!base) return plan;
  for (const field of syncFields(remote)) {
    const value = local[field];
    if (!Object.hasOwn(base, field)) continue;
    if ((field === "status" && !mediaInfo(remote).statuses.includes(value)) ||
        (field === "score" && (!Number.isInteger(value) || value < 0 || value > 10)) ||
        (BOOK_FIELDS[field] && !validCount(value))) {
      throw new LibraryError(`本地 ${field} 属性无效`);
    }
    const localChanged = value !== base[field], remoteChanged = remote[field] !== base[field];
    if (localChanged && remoteChanged && value !== remote[field]) {
      plan.conflicts.push({ field, local: value, remote: remote[field], base: base[field] });
    } else if (localChanged) {
      plan.merged[field] = value;
      if (value !== remote[field]) plan.patch[field === "status" ? "type" : BOOK_FIELDS[field] || "rate"] = field === "status" ? TYPES[value] : value;
    }
  }
  if (base.episodes && remote.episodes) {
    if (!Array.isArray(local.watched_episode_ids)) throw new LibraryError("watched_episode_ids 必须是剧集 ID 列表");
    const desired = new Set(local.watched_episode_ids);
    for (const id of desired) {
      if (!Number.isSafeInteger(id) || !(id in base.episodes)) throw new LibraryError("存在未同步过的剧集 ID，请先刷新剧集列表");
    }
    plan.merged.episodes = { ...remote.episodes };
    for (const [id, before] of Object.entries(base.episodes)) {
      const localWatched = desired.has(Number(id));
      if (localWatched === (before === 2)) continue;
      const after = remote.episodes[id], wanted = localWatched ? 2 : 0;
      if (after === undefined || (after !== before && after !== wanted)) {
        plan.conflicts.push({ field: `剧集 ${id}`, local: wanted, remote: after, base: before });
      } else if (wanted !== after) {
        plan.episodeChanges.push({ id: Number(id), type: wanted });
        plan.merged.episodes[id] = wanted;
      }
    }
  }
  return plan;
}

function hasWrites(plan) {
  return Object.keys(plan.patch).length > 0 || plan.episodeChanges.length > 0;
}

function episodeRange(episodes, id) {
  const target = episodes?.find(row => row.episode?.id === id)?.episode;
  if (!target || target.type !== 0 || !Number.isFinite(target.sort)) throw new LibraryError("只有本篇章节可以使用“看到”，请刷新后再操作");
  const rows = episodes.filter(row => row.episode?.type === 0 && Number.isFinite(row.episode.sort) && row.episode.sort <= target.sort);
  const ids = rows.map(row => row.episode.id);
  if (!ids.length || ids.some(value => !Number.isSafeInteger(value) || value <= 0) || new Set(ids).size !== ids.length) throw new LibraryError("章节范围异常，请刷新后再操作");
  return ids.sort((a, b) => a - b);
}

function planImmediateAction(remote, action, expected, episodes) {
  const plan = { patch: {}, episodeChanges: [] };
  let actual, wanted;
  if (action.kind === "status") {
    if (!mediaInfo(remote).statuses.includes(action.value) || !mediaInfo(remote).statuses.includes(expected)) throw new LibraryError("请选择有效的收藏状态");
    actual = remote.status;
    wanted = action.value;
    if (actual !== wanted) plan.patch.type = TYPES[wanted];
  } else if (action.kind === "book") {
    if (mediaInfo(remote).id !== 1 || !Object.hasOwn(BOOK_FIELDS, action.field) ||
        !validCount(action.value) || !validCount(expected)) throw new LibraryError("书籍进度必须是非负整数");
    actual = remote[action.field];
    wanted = action.value;
    if (actual !== wanted) plan.patch[BOOK_FIELDS[action.field]] = wanted;
  } else if (action.kind === "episode") {
    if (!Number.isSafeInteger(action.id) || action.id <= 0 || ![0, 1, 2, 3].includes(action.value) ||
        ![0, 1, 2, 3].includes(expected) || !Object.hasOwn(remote.episodes || {}, action.id)) {
      throw new LibraryError("剧集信息已变化，请刷新后再操作");
    }
    actual = remote.episodes[action.id];
    wanted = action.value;
    if (actual !== wanted) plan.episodeChanges.push({ id: action.id, type: wanted });
  } else if (action.kind === "episode_until") {
    const ids = episodeRange(episodes, action.id);
    if (!expected || typeof expected !== "object" || Array.isArray(expected) || Object.keys(expected).length !== ids.length ||
      ids.some(id => !Object.hasOwn(expected, id) || ![0, 1, 2, 3].includes(expected[id]) || !Object.hasOwn(remote.episodes || {}, id))) {
      throw new LibraryError("章节范围已变化，请刷新后再操作");
    }
    for (const id of ids) {
      if (remote.episodes[id] !== expected[id] && remote.episodes[id] !== 2) throw new LibraryError("Bangumi 上的章节范围已经变化，请刷新后重新选择");
      if (remote.episodes[id] !== 2) plan.episodeChanges.push({ id, type: 2 });
    }
    plan.episodeIds = ids;
    return plan;
  } else throw new LibraryError("不支持的进度操作");
  if (actual !== expected && actual !== wanted) {
    throw new LibraryError("Bangumi 上的这一项已经变化，请刷新后重新选择");
  }
  return plan;
}

function rebaseImmediateAction(local, base, remote, action, episodeIds = []) {
  const nextBase = { ...remote }, merged = { ...remote };
  if (remote.episodes) {
    nextBase.episodes = { ...remote.episodes };
    merged.episodes = { ...remote.episodes };
  }
  for (const field of syncFields(remote)) {
    const targeted = (action.kind === "status" && field === "status") || (action.kind === "book" && field === action.field);
    if (!targeted && Object.hasOwn(base, field) && local[field] !== base[field]) {
      merged[field] = local[field];
      nextBase[field] = base[field];
    }
  }
  if (base.episodes && remote.episodes) {
    const localWatched = new Set(local.watched_episode_ids || []);
    for (const [id, before] of Object.entries(base.episodes)) {
      if (action.kind === "episode" && Number(id) === action.id || action.kind === "episode_until" && episodeIds.includes(Number(id))) continue;
      const wanted = localWatched.has(Number(id));
      if (wanted === (before === 2)) continue;
      merged.episodes[id] = wanted ? 2 : 0;
      nextBase.episodes[id] = before;
    }
    for (const id of localWatched) {
      if (!Object.hasOwn(base.episodes, id)) merged.episodes[id] = 2;
    }
  }
  let state = "已同步";
  try {
    const remaining = planSync({
      ...merged, watched_episode_ids: watchedIds(merged.episodes)
    }, nextBase, remote);
    if (remaining.conflicts.length) state = "冲突";
    else if (hasWrites(remaining)) state = "待回写";
  } catch { state = "待回写"; }
  return { merged, baseline: nextBase, state };
}

function actionMatches(remote, action, episodeIds = []) {
  if (action.kind === "episode") return remote.episodes?.[action.id] === action.value;
  if (action.kind === "episode_until") return episodeIds.length > 0 && episodeIds.every(id => remote.episodes?.[id] === 2);
  return remote[action.kind === "book" ? action.field : "status"] === action.value;
}

function safeName(value) {
  const name = String(value || "").replace(/[\\/:*?"<>|[\]#^\r\n\u0000-\u001f]/g, " ").trim().slice(0, 100);
  return name.replace(/[. ]+$/, "") || "未命名";
}

function savePath(root, folder) {
  if (typeof root !== "string" || !root.trim() || /[\r\n\0]/.test(root) ||
      !(/^\//.test(root) || /^[A-Za-z]:[\\/]/.test(root) || /^\\\\[^\\]+\\[^\\]+/.test(root))) {
    throw new LibraryError("下载根目录必须是 qBittorrent 所在机器的绝对路径");
  }
  if (!folder || safeName(folder) !== folder || folder === "." || folder === "..") {
    throw new LibraryError("动画子目录必须是单个有效目录名，不能包含路径分隔符");
  }
  const sep = root.startsWith("/") ? "/" : "\\";
  if (sep === "\\" && /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(folder)) {
    throw new LibraryError("动画子目录不能使用 Windows 保留名称");
  }
  return root.replace(/[\\/]+$/, "") + sep + folder;
}

function collectFeeds(tree, found = new Set()) {
  for (const value of Object.values(tree || {})) {
    if (!value || typeof value !== "object") continue;
    if (typeof value.url === "string") found.add(value.url);
    else collectFeeds(value, found);
  }
  return found;
}

function makeRule(note, root, previous = {}) {
  if (!Number.isSafeInteger(note.bgm_id) || note.bgm_id <= 0) throw new LibraryError("动画缺少有效 bgm_id");
  if (typeof note.rss_enabled !== "boolean") throw new LibraryError("rss_enabled 必须是布尔值");
  if (!note.rss_enabled) return { ...previous, enabled: false };
  if (!Array.isArray(note.rss_feeds) || !note.rss_feeds.length) throw new LibraryError("已启用订阅的动画必须填写 RSS 源");
  const feeds = [...new Set(note.rss_feeds.map(url => webUrl(url, "RSS").href))];
  const include = String(note.rss_include || "").trim(), exclude = String(note.rss_exclude || "").trim();
  if (!include || /^[*?\s|]+$/.test(include)) throw new LibraryError("订阅必须填写明确的匹配关键词，不能匹配所有资源");
  if (note.rss_regex) {
    let expression;
    try { expression = new RegExp(include); if (exclude) new RegExp(exclude); } catch { throw new LibraryError("RSS 正则表达式无效"); }
    if (expression.test("")) throw new LibraryError("RSS 包含正则不能匹配空字符串，请填写明确的番名或字幕组");
  }
  const target = savePath(root, note.download_folder);
  return {
    ...previous,
    enabled: true, mustContain: include, mustNotContain: exclude, useRegex: note.rss_regex === true,
    episodeFilter: "", smartFilter: false, ignoreDays: 0,
    previouslyMatchedEpisodes: previous.previouslyMatchedEpisodes || [], lastMatch: previous.lastMatch || "",
    affectedFeeds: feeds, assignedCategory: "", savePath: target, addPaused: false,
    torrentParams: {
      ...(previous.torrentParams || {}),
      save_path: target, use_auto_tmm: false, category: "", stopped: false
    }
  };
}

class QbitClient {
  constructor(baseUrl, username, password, send = transport, options = {}) {
    const url = webUrl(baseUrl, "qBittorrent 地址");
    if (url.search) throw new LibraryError("qBittorrent 地址不能包含查询参数");
    this.base = url.href.replace(/\/$/, "");
    this.origin = url.origin;
    this.username = username;
    this.password = password;
    this.send = send;
    this.authMode = options.authMode || "password";
    if (!["password", "api-key"].includes(this.authMode)) throw new LibraryError("qBittorrent 认证方式无效");
    this.apiKey = this.authMode === "api-key" && typeof options.apiKey === "string" ? options.apiKey.trim() : "";
    if (this.authMode === "api-key" && !/^qbt_[A-Za-z0-9]{28}$/.test(this.apiKey)) throw new LibraryError("qBittorrent API 密钥格式无效，请在钥匙串中配置客户端生成的密钥");
    this.timeout = Number.isFinite(options.timeout) ? Math.max(1000, Math.min(120000, options.timeout)) : 30000;
    this.log = options.log || (() => {});
    this.sessionCookies = new Map();
    this.cookie = "";
  }
  receiveCookies(headers) {
    for (const [header, values] of Object.entries(headers || {})) {
      if (header.toLowerCase() !== "set-cookie") continue;
      for (const value of Array.isArray(values) ? values : [values]) {
        const pair = String(value).split(";")[0].trim();
        const match = /^(SID|QBT_SID_\d+)=(.*)$/.exec(pair);
        if (!match) continue;
        // Cookie 中的端口由服务端决定，反向代理地址可能使用另一个端口。
        if (!match[2] || /;\s*max-age=0(?:;|$)/i.test(String(value))) this.sessionCookies.delete(match[1]);
        else this.sessionCookies.set(match[1], match[2]);
      }
    }
    this.cookie = [...this.sessionCookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
  async request(path, params) {
    if (!/^[a-zA-Z][a-zA-Z0-9_/]*(?:\?[^\r\n#]*)?$/.test(path)) throw new LibraryError("qBittorrent 接口路径无效");
    if (this.authMode === "api-key" && path.startsWith("auth/")) throw new LibraryError("API 密钥认证不调用登录或退出接口");
    const start = Date.now(), route = "/api/v2/" + path.split("?")[0], method = params ? "POST" : "GET";
    let result;
    let body, contentType;
    if (params) {
      if (path === "torrents/add" && Buffer.isBuffer(params.torrents)) {
        const form = new FormData();
        for (const [key, value] of Object.entries(params)) {
          if (key === "torrents") form.append(key, new Blob([value]), "resource.torrent");
          else form.append(key, String(value));
        }
        const encoded = new Response(form);
        contentType = encoded.headers.get("content-type");
        body = Buffer.from(await encoded.arrayBuffer());
      } else {
        contentType = "application/x-www-form-urlencoded";
        body = new URLSearchParams(params).toString();
      }
    }
    try { result = await this.send({
      url: `${this.base}/api/v2/${path}`, method: params ? "POST" : "GET",
      headers: {
        Referer: this.base + "/", Origin: this.origin,
        ...(this.authMode === "api-key" ? { Authorization: `Bearer ${this.apiKey}` } : this.cookie ? { Cookie: this.cookie } : {}),
        ...(params ? { "Content-Type": contentType } : {})
      },
      timeout: this.timeout,
      ...(params ? { body } : {})
    }); } catch (error) {
      const timeout = /超过|超时|timeout|timed out/i.test(error?.message || "");
      this.record({ method, path: route, code: timeout ? "TIMEOUT" : "CONNECT_FAILED", durationMs: Date.now() - start });
      throw new LibraryError(timeout ? `qBittorrent 请求超时（${this.timeout / 1000} 秒），请检查客户端是否运行` : "无法连接 qBittorrent，请检查 Web UI 地址、端口及客户端状态");
    }
    this.record({ method, path: route, status: result.status, durationMs: Date.now() - start });
    if (this.authMode === "password") this.receiveCookies(result.headers);
    if (result.status < 200 || result.status >= 300) {
      throw new LibraryError(`qBittorrent ${path.split("?")[0]} 返回 HTTP ${result.status}${[401, 403].includes(result.status) ? "，请检查密钥或用户名与密码" : ""}`);
    }
    return result;
  }
  record(fields) { try { void this.log("qbit.request", fields); } catch {} }
  async login() {
    if (this.authMode === "password") {
      const response = await this.request("auth/login", { username: this.username || "", password: this.password || "" });
      // 5.2 使用空响应表示成功，旧版返回 Ok.；最终通过受保护接口核对会话。
      const body = response.text.trim();
      if (body !== "" && body !== "Ok.") throw new LibraryError("qBittorrent 登录失败");
    }
    const version = await this.request("app/version");
    if (!/^v?\d+\.\d+(?:\.\d+)?[\w.+-]*$/.test(version.text.trim())) {
      throw new LibraryError("登录后版本接口返回异常，请检查 qBittorrent 地址");
    }
    return version.text.trim();
  }
  async connectionInfo() {
    const version = await this.login();
    const [api, torrents, rules, feeds] = await Promise.all([
      this.request("app/webapiVersion"), this.json("torrents/info"), this.json("rss/rules"), this.json("rss/items")
    ]);
    const apiVersion = api.text.trim();
    if (!/^\d+\.\d+(?:\.\d+)?$/.test(apiVersion) || !Array.isArray(torrents) ||
        !rules || Array.isArray(rules) || typeof rules !== "object" || !feeds || Array.isArray(feeds) || typeof feeds !== "object") {
      throw new LibraryError("qBittorrent 连接响应格式异常，请检查 Web UI 地址与版本");
    }
    return { version, apiVersion, torrentCount: torrents.length, ruleCount: Object.keys(rules).length, feedCount: collectFeeds(feeds).size };
  }
  async json(path) { return jsonResponse(await this.request(path), "qBittorrent"); }
  async preview(notes, root, prefix) {
    const [rules, tree, preferences] = await Promise.all([
      this.json("rss/rules"), this.json("rss/items"), this.json("app/preferences")
    ]);
    const rows = [], names = new Set(), feeds = collectFeeds(tree);
    for (const note of notes) {
      const name = `${prefix}${note.bgm_id}`;
      if (names.has(name)) throw new LibraryError("存在重复 Bangumi ID 的动画笔记");
      names.add(name);
      if (!note.rss_enabled && !rules[name]) continue;
      const rule = makeRule(note, root, rules[name]);
      rows.push({ name, title: note.title || String(note.bgm_id), rule });
    }
    return {
      rows, feeds, enableRss: rows.some(row => row.rule.enabled) && (!preferences.rss_processing_enabled || !preferences.rss_auto_downloading_enabled),
      otherEnabledRules: Object.entries(rules).filter(([name, rule]) => rule.enabled && !name.startsWith(prefix)).length
    };
  }
  async apply(plan, prefix) {
    let applied = 0;
    try {
      // 先添加源，再写规则；保留历史匹配状态，避免每次同步都重置 RSS 去重记录。
      const latest = await this.json("rss/rules");
      for (const row of plan.rows) {
        if (!row.name.startsWith(prefix)) throw new LibraryError("拒绝写入其他来源的 RSS 规则");
        for (const url of row.rule.affectedFeeds || []) {
          if (!row.rule.enabled || plan.feeds.has(url)) continue;
          await this.request("rss/addFeed", { url });
          plan.feeds.add(url);
        }
        const rule = {
          ...row.rule,
          previouslyMatchedEpisodes: latest[row.name]?.previouslyMatchedEpisodes || row.rule.previouslyMatchedEpisodes || [],
          lastMatch: latest[row.name]?.lastMatch || row.rule.lastMatch || ""
        };
        await this.request("rss/setRule", { ruleName: row.name, ruleDef: JSON.stringify(rule) });
        applied++;
      }
      if (plan.enableRss && plan.rows.some(row => row.rule.enabled)) {
        await this.request("app/setPreferences", {
          json: JSON.stringify({ rss_processing_enabled: true, rss_auto_downloading_enabled: true })
        });
      }
      const actual = await this.json("rss/rules");
      for (const row of plan.rows) {
        const rule = actual[row.name];
        if (!rule || rule.enabled !== row.rule.enabled ||
            (rule.enabled && (String(rule.torrentParams?.save_path ?? rule.savePath).replace(/[\\/]+$/, "") !== row.rule.savePath ||
              rule.mustContain !== row.rule.mustContain || rule.mustNotContain !== row.rule.mustNotContain ||
              rule.useRegex !== row.rule.useRegex ||
              JSON.stringify([...(rule.affectedFeeds || [])].sort()) !== JSON.stringify([...row.rule.affectedFeeds].sort()) ||
              rule.torrentParams?.use_auto_tmm === true))) {
          throw new LibraryError("规则写入后的核对未通过，请在 qBittorrent 检查");
        }
      }
      return applied;
    } catch (e) {
      throw new LibraryError(`已写入 ${applied}/${plan.rows.length} 条规则；${e instanceof LibraryError ? e.message : "操作失败"}。可重新预览并重试，已加入的下载不会自动撤销`);
    }
  }
}

module.exports = {
  STATUS, TYPES, MEDIA_TYPES, BOOK_FIELDS, mediaInfo, statusLabel, syncFields, validCount, progressText, actionMatches,
  LibraryError, webUrl, transport, pageAll, BangumiClient, snapshot, watchedIds, planSync,
  hasWrites, episodeRange, planImmediateAction, rebaseImmediateAction, safeName, savePath, collectFeeds, makeRule, QbitClient
};
