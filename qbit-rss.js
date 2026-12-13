"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs/promises");
const { LibraryError } = require("./core");
const RULE = "media-library-mikan";
const FEED = "Media Library - Mikan";

function sourceUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new LibraryError("请选择钥匙串中保存的蜜柑 RSS 地址"); }
  if (url.protocol !== "https:" || !["mikanani.me", "mikanime.tv"].includes(url.hostname) ||
      url.pathname !== "/RSS/MyBangumi" || !url.searchParams.get("token") || url.username || url.password || url.hash) {
    throw new LibraryError("需要有效的蜜柑个人订阅 RSS 地址，完整地址仅保存在钥匙串");
  }
  return url.href;
}
function fingerprint(url) { return crypto.createHash("sha256").update(url).digest("hex"); }
function findFeed(tree, url, parent = "") {
  for (const [name, value] of Object.entries(tree || {})) {
    if (!value || typeof value !== "object") continue;
    const itemPath = parent ? parent + "\\" + name : name;
    if (value.url === url) return { ...value, itemPath };
    if (!value.url) { const found = findFeed(value, url, itemPath); if (found) return found; }
  }
  return null;
}
function articles(feed) {
  if (!Array.isArray(feed?.articles)) throw new LibraryError("RSS 资源数据格式异常，未开启自动下载");
  return feed.articles;
}
function definition(url, destination, previous = {}, enabled = true) {
  return { ...previous, enabled, mustContain: "", mustNotContain: "", useRegex: false,
    affectedFeeds: [url], smartFilter: false, episodeFilter: "", ignoreDays: 0,
    previouslyMatchedEpisodes: previous.previouslyMatchedEpisodes || [], lastMatch: previous.lastMatch || "",
    savePath: destination, assignedCategory: "", addPaused: false,
    torrentParams: { ...previous.torrentParams, save_path: destination, use_auto_tmm: false, category: "", stopped: false } };
}
const normalizePath = value => String(value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

class MikanRss {
  constructor(plugin, { sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), attempts = 60 } = {}) {
    Object.assign(this, { plugin, sleep, attempts }); this.running = false;
  }
  get destination() { return require("./download-model").resourceRoot(this.plugin.settings); }
  source() { return sourceUrl(this.plugin.secret("mikanRssSecret", "蜜柑 RSS")); }
  async exclusive(work) {
    if (this.running) throw new LibraryError("订阅操作正在进行，请稍候");
    this.running = true; this.error = ""; this.plugin.notifyQbitSettings();
    try { return await work(); }
    catch (error) {
      this.error = error instanceof LibraryError ? error.message : "订阅操作失败，请检查 qBittorrent 及网络后重试";
      this.plugin.logger?.record("qbit.rss.failed", { code: "RSS_FAILED" });
      throw new LibraryError(this.error);
    } finally { this.running = false; this.plugin.notifyQbitSettings(); }
  }
  async loadedFeed(client, url) {
    for (let i = 0; i < this.attempts; i++) {
      const feed = findFeed(await client.json("rss/items?withData=true"), url);
      if (!feed) throw new LibraryError("qBittorrent 中没有找到此订阅源，请重新启用");
      if (feed.hasError && !feed.isLoading) throw new LibraryError("qBittorrent 获取 RSS 失败，未完成首次初始化；请检查客户端网络后重试");
      if (feed.isLoading === false && feed.hasError === false) { articles(feed); return feed; }
      await this.sleep(500);
    }
    throw new LibraryError("等待 RSS 更新超时；首次初始化未完成时不会开启下载，可稍后重试");
  }
  async enable() { return this.exclusive(async () => {
    const p = this.plugin, url = this.source(), sourceHash = fingerprint(url), client = p.qbitClient();
    const identity = p.qbitSettingsIdentity(), destination = this.destination;
    const guard = () => {
      if (p.unloaded || p.qbitSettingsIdentity() !== identity || this.source() !== url || this.destination !== destination) {
        throw new LibraryError("连接或订阅配置已变化，请重新操作");
      }
    };
    await client.login();
    const rules = await client.json("rss/rules");
    guard();
    const previous = rules[RULE];
    if (previous && previous.affectedFeeds?.some(feed => feed !== url)) throw new LibraryError("插件规则关联了其他订阅源，请先检查 qBittorrent 中的规则");
    // Transfer only this source out of conflicting rules, preserving every other source.
    const conflicts = Object.entries(rules).filter(([name, rule]) => name !== RULE && rule.enabled && rule.affectedFeeds?.includes(url));
    if (conflicts.length) {
      const backupName = "media-library-mikan-rules-" + sourceHash.slice(0, 16);
      if (!p.app.secretStorage.getSecret(backupName)) await p.app.secretStorage.setSecret(backupName, JSON.stringify(Object.fromEntries(conflicts)));
      for (const [name, rule] of conflicts) {
        guard();
        const affectedFeeds = rule.affectedFeeds.filter(feed => feed !== url);
        await client.request("rss/setRule", { ruleName: name, ruleDef: JSON.stringify({ ...rule, affectedFeeds, enabled: affectedFeeds.length > 0 }) });
      }
    }
    const current = await client.json("rss/rules");
    if (Object.entries(current).some(([name, rule]) => name !== RULE && rule.enabled && rule.affectedFeeds?.includes(url))) {
      throw new LibraryError("此 RSS 仍有其他启用规则，未开启插件下载，请检查 qBittorrent");
    }
    let feed = findFeed(await client.json("rss/items?withData=true"), url);
    const saved = p.state.qbitRss;
    const initialized = saved?.sourceHash === sourceHash && !!saved.initializedAt;
    if (initialized && (!feed || feed.uid !== saved.feedUid)) throw new LibraryError("订阅源缓存已更换，已停止操作以避免重新下载旧资源，请先核对 qBittorrent");
    if (!initialized) {
      guard();
      // No enabled rule may see the first batch before it has been marked read.
      await client.request("rss/setRule", { ruleName: RULE, ruleDef: JSON.stringify(definition(url, this.destination, previous, false)) });
      if (!feed) await client.request("rss/addFeed", { url, path: FEED });
      else await client.request("rss/refreshItem", { itemPath: feed.itemPath });
      feed = await this.loadedFeed(client, url);
      guard();
      const count = articles(feed).length;
      await client.request("rss/markAsRead", { itemPath: feed.itemPath });
      const marked = findFeed(await client.json("rss/items?withData=true"), url);
      if (!marked || typeof marked.uid !== "string" || !marked.uid || marked.uid !== feed.uid || articles(marked).some(article => article.isRead !== true)) throw new LibraryError("旧资源跳过状态核对失败，未开启自动下载，请重试");
      guard();
      p.state.qbitRss = { sourceHash, feedUid: marked.uid, initializedAt: new Date().toISOString(), skipped: count };
      await p.save();
    }
    guard();
    await fs.mkdir(this.destination, { recursive: true });
    await client.request("rss/setRule", { ruleName: RULE, ruleDef: JSON.stringify(definition(url, this.destination, (await client.json("rss/rules"))[RULE])) });
    const preferences = await client.json("app/preferences");
    if (!preferences.rss_processing_enabled || !preferences.rss_auto_downloading_enabled) {
      const otherEnabled = Object.entries(await client.json("rss/rules")).some(([name, rule]) => name !== RULE && rule.enabled);
      if (otherEnabled) {
        await client.request("rss/setRule", { ruleName: RULE, ruleDef: JSON.stringify(definition(url, this.destination, (await client.json("rss/rules"))[RULE], false)) });
        throw new LibraryError("开启全局 RSS 会同时启动其他规则；插件规则已暂停，请先在 qBittorrent 确认其他订阅");
      }
      await client.request("app/setPreferences", { json: JSON.stringify({ rss_processing_enabled: true, rss_auto_downloading_enabled: true }) });
    }
    const info = await this.inspect(client, url);
    if (!info.enabled || !info.pathCorrect) throw new LibraryError("自动下载写入后的核对未通过，请重试");
    p.logger?.record("qbit.rss.enabled", { code: "RSS_ENABLED" });
    p.notify(`自动下载已启用，首次跳过 ${p.state.qbitRss.skipped} 条已有资源`);
    return info;
  }); }
  async pause() { return this.exclusive(async () => {
    const url = this.source(), client = this.plugin.qbitClient(); await client.login();
    const rule = (await client.json("rss/rules"))[RULE];
    if (rule && (rule.affectedFeeds?.length !== 1 || rule.affectedFeeds[0] !== url)) throw new LibraryError("插件规则的订阅源已变化，请先检查 qBittorrent");
    if (rule) await client.request("rss/setRule", { ruleName: RULE, ruleDef: JSON.stringify({ ...rule, enabled: false }) });
    const info = await this.inspect(client, url);
    if (info.ruleEnabled) throw new LibraryError("暂停状态核对失败，请检查 qBittorrent");
    this.plugin.notify("已暂停此 RSS 的自动下载，现有任务继续运行"); return info;
  }); }
  async refresh() { return this.exclusive(async () => {
    const url = this.source(), client = this.plugin.qbitClient(); await client.login();
    const feed = findFeed(await client.json("rss/items?withData=true"), url);
    if (feed) { await client.request("rss/refreshItem", { itemPath: feed.itemPath }); await this.loadedFeed(client, url); }
    return this.inspect(client, url);
  }); }
  async useSystemProxy() { return this.exclusive(async () => {
    const p = this.plugin, client = p.qbitClient();
    if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(client.base).hostname)) throw new LibraryError("只可为本机 qBittorrent 使用此电脑的系统代理");
    const resolved = await p.resolveSystemProxy("https://mikanani.me");
    const match = /^(PROXY|SOCKS5) (127\.0\.0\.1|localhost):(\d+)(?:;|$)/.exec(resolved);
    if (!match || +match[3] < 1 || +match[3] > 65535) throw new LibraryError("没有可用的本机 HTTP / SOCKS5 系统代理，请在 qBittorrent 中手动配置 RSS 网络");
    await client.login();
    const prefs = await client.json("app/preferences");
    const proxy = { proxy_type: match[1] === "PROXY" ? "HTTP" : "SOCKS5", proxy_ip: match[2], proxy_port: +match[3], proxy_auth_enabled: false, proxy_rss: true, proxy_misc: true };
    const same = prefs.proxy_type === proxy.proxy_type && prefs.proxy_ip === proxy.proxy_ip && prefs.proxy_port === proxy.proxy_port && !prefs.proxy_auth_enabled;
    if (!same && (prefs.proxy_bittorrent || prefs.proxy_peer_connections || prefs.proxy_misc || (prefs.proxy_type && prefs.proxy_type !== "None"))) {
      throw new LibraryError("客户端已有其他代理配置，请在 qBittorrent 中确认后自行调整 RSS 网络");
    }
    if (p.unloaded) throw new LibraryError("插件已关闭，请重新操作");
    await client.request("app/setPreferences", { json: JSON.stringify(proxy) });
    const after = await client.json("app/preferences");
    if (Object.entries(proxy).some(([key, value]) => after[key] !== value) || ["proxy_bittorrent", "proxy_peer_connections"].some(key => after[key] !== prefs[key])) {
      throw new LibraryError("RSS 代理写入核对失败，请在 qBittorrent 检查");
    }
    p.notify("RSS 与种子文件 HTTP 请求已使用本机系统代理，BT 流量设置保持不变");
    return { type: proxy.proxy_type, host: proxy.proxy_ip, port: proxy.proxy_port, nonBtOnly: true };
  }); }
  async inspect(client, url) {
    const [tree, rules, prefs, torrents] = await Promise.all([client.json("rss/items?withData=true"), client.json("rss/rules"), client.json("app/preferences"), client.json("torrents/info")]);
    const feed = findFeed(tree, url), rule = rules[RULE], expected = this.destination;
    const pathCorrect = normalizePath(rule?.torrentParams?.save_path ?? rule?.savePath) === normalizePath(expected) && rule?.torrentParams?.use_auto_tmm === false;
    const sourceCorrect = rule?.affectedFeeds?.length === 1 && rule.affectedFeeds[0] === url;
    const info = { enabled: !!(sourceCorrect && pathCorrect && rule.enabled && prefs.rss_processing_enabled && prefs.rss_auto_downloading_enabled),
      ruleEnabled: !!rule?.enabled, pathCorrect, present: !!feed, loading: !!feed?.isLoading, hasError: !!feed?.hasError,
      articleCount: Array.isArray(feed?.articles) ? feed.articles.length : 0, intervalMinutes: prefs.rss_refresh_interval,
      lastBuildDate: Number.isFinite(Date.parse(feed?.lastBuildDate)) ? new Date(feed.lastBuildDate).toISOString() : null,
      taskCount: torrents.filter(task => normalizePath(task.save_path) === normalizePath(expected)).length,
      checkedAt: new Date().toISOString(), destination: expected };
    this.status = info; return info;
  }
}
module.exports = { MikanRss, sourceUrl, findFeed, definition, RULE, FEED };
