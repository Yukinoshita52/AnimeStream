"use strict";
const path = require("node:path"),
  fs = require("node:fs/promises"),
  crypto = require("node:crypto");
const M = require("./download-model"),
  { LibraryError } = require("./core");
const S = require("./download-scheduler");
const LABELS = {
  disabled: "未启用",
  ignored: "已忽略",
  filtered: "已过滤",
  ambiguous: "版本待选择",
  naming: "目录待命名",
  missing: "缺失，待补齐",
  verify: "本地已有，待校验",
  complete: "已存在",
  downloading: "下载中",
  paused: "任务已暂停",
  checking: "正在校验",
  conflict: "位置 / 文件冲突",
  waiting: "等待重试",
  failed: "处理失败",
  unresolved: "作品待识别",
  adding: "等待任务返回",
  configuring: "配置任务",
  configure: "配置任务",
  repair: "待校验补齐"
};
function connectionFailed(response) {
  const failure = response?.failure;
  return failure?.phase === "connect" && !failure.status && failure.code !== "REDIRECT";
}
function shareLimits(task, preferences) {
  let ratio = task?.ratio_limit;
  if (!Number.isFinite(ratio) || ratio === -2) ratio = task?.max_ratio;
  if (!Number.isFinite(ratio) || ratio === -2) {
    if (typeof preferences?.max_ratio_enabled !== "boolean") throw new LibraryError("无法读取做种目标，任务暂不启动");
    ratio = preferences.max_ratio_enabled ? preferences.max_ratio : -1;
  }
  if (!Number.isFinite(ratio) || (ratio < 0 && ratio !== -1)) throw new LibraryError("做种目标无效，任务暂不启动");
  return {
    ratioLimit: ratio === -1 ? -1 : Math.max(1, ratio),
    seedingTimeLimit: -1,
    inactiveSeedingTimeLimit: -1,
    shareLimitAction: "Stop"
  };
}
const sharingMatches = (task, limits) =>
  task.ratio_limit === limits.ratioLimit &&
  task.seeding_time_limit === -1 &&
  task.inactive_seeding_time_limit === -1 &&
  task.share_limit_action === "Stop";
class DownloadEngine {
  constructor(plugin, { store, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    this.plugin = plugin;
    this.store =
      store || new M.Store(path.join(plugin.app.vault.adapter.getBasePath(), "AnimeStream", "downloads.json"));
    this.poll = new S.PollCache(
      store
        ? store.file + ".poll-cache.json"
        : path.join(
            plugin.app.vault.adapter.getBasePath(),
            plugin.manifest?.dir || ".obsidian/plugins/media-library",
            "cache",
            "download-poll.json"
          )
    );
    this.sleep = sleep;
    this.rows = [];
    this.listeners = new Set();
    this.pendingWorks = new Set();
    this.titles = new Map();
    this.error = "";
    this.disposed = false;
    this.progress = "";
    this.lastRun = null;
  }
  async load() {
    await this.store.load();
    await this.poll.load();
  }
  get data() {
    return this.store.data;
  }
  get root() {
    return M.resourceRoot(this.plugin.settings);
  }
  changed() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {}
    }
    this.plugin.notifyQbitSettings?.();
  }
  guard(work, rules) {
    if (this.blocked || this.disposed || this.plugin.unloaded) throw new LibraryError(this.blocked || "下载管理已停止");
    if (this.automatic && this.plugin.settings.autoDownloads === false) throw new LibraryError("自动下载已暂停");
    if (work && JSON.stringify(this.data.works[work.id]?.rules) !== rules)
      throw new LibraryError("下载规则已变化，正在重新比对");
  }
  async publicRequest(url, binary = false) {
    const cache = this.poll.data;
    this.guard();
    if (cache.retryUntil > Date.now()) {
      if (!cache.connectionFailed) throw new LibraryError("资源源站暂时不可用，已保留设置并等待重试");
    } else {
      const result = await this.plugin.nativeNetwork.request({
        url, ...(binary ? { responseType: "base64" } : {}), timeout: 30000, maxBytes: 4 * 1024 * 1024
      });
      this.guard();
      if (!connectionFailed(result)) return result;
    }
    const result = await this.plugin.nativeNetwork.mikanPublic(new URL(url).pathname, binary);
    this.guard();
    return result;
  }
  async text(url) {
    const result = await this.publicRequest(url);
    if (result.failure || result.status !== 200) throw new LibraryError("远端资源读取失败，请检查网络后重试");
    return this.plugin.parseDownloadDocument(result.text, "text/html");
  }
  get smartPlan() {
    return S.plan(this.data, Date.now(), {
      ordinaryMinutes: this.plugin.settings.downloadIntervalMinutes,
      smart: this.plugin.settings.smartDownloads !== false
    });
  }
  async savePoll() {
    try {
      await this.poll.save();
    } catch {
      this.plugin.logger?.record("download.failed", { code: "POLL_CACHE_SAVE_FAILED" });
    }
  }
  async readFeed(url, sourceHash) {
    this.poll.reset(sourceHash);
    const cache = this.poll.data;
    this.feedChanged = [];
    if (cache.retryUntil > Date.now()) return null;
    const reusable =
      this.data.sourceHash === sourceHash &&
      Array.isArray(cache.itemIds) &&
      cache.itemIds.length > 0 &&
      cache.itemIds.every(id => !!this.data.resources[id]);
    const headers = {};
    if (reusable) {
      if (typeof cache.etag === "string" && cache.etag.length <= 1000 && !/[\r\n]/.test(cache.etag))
        headers["If-None-Match"] = cache.etag;
      if (
        typeof cache.lastModified === "string" &&
        cache.lastModified.length <= 100 &&
        !/[\r\n]/.test(cache.lastModified)
      )
        headers["If-Modified-Since"] = cache.lastModified;
    }
    cache.lastAttemptAt = Date.now();
    this.guard();
    let response;
    try {
      response = await this.plugin.nativeNetwork.request({
        url,
        headers,
        allowNotModified: true,
        timeout: 30000,
        maxBytes: 4 * 1024 * 1024
      });
      this.guard();
      if (response.status === 304 && !reusable)
        response = await this.plugin.nativeNetwork.request({
          url,
          allowNotModified: true,
          timeout: 30000,
          maxBytes: 4 * 1024 * 1024
        });
      this.guard();
      if (response.failure || ![200, 304].includes(response.status) || (response.status === 304 && !reusable))
        throw new LibraryError("订阅源暂时不可用");
      const items =
        response.status === 304
          ? cache.itemIds.map(id => this.data.resources[id])
          : M.parseRss(this.plugin.parseDownloadDocument(response.text, "application/xml"));
      if (response.status === 200) {
        cache.itemIds = items.map(r => r.id);
        delete cache.etag;
        delete cache.lastModified;
      }
      cache.lastSuccessAt = Date.now();
      cache.failures = 0;
      delete cache.connectionFailed;
      cache.retryUntil = 0;
      if (response.headers?.etag) cache.etag = response.headers.etag;
      if (response.headers?.["last-modified"]) cache.lastModified = response.headers["last-modified"];
      this.plugin.logger?.record("download.poll", {
        status: response.status,
        durationMs: Date.now() - cache.lastAttemptAt,
        reason: response.status === 304 ? "NOT_MODIFIED" : "FEED_READ"
      });
      await this.savePoll();
      return items;
    } catch (error) {
      if (this.disposed || this.plugin.unloaded || (this.automatic && this.plugin.settings.autoDownloads === false))
        throw error;
      cache.connectionFailed = connectionFailed(response);
      cache.failures = (cache.failures || 0) + 1;
      cache.retryUntil = Date.now() + S.retryDelay(response?.headers?.["retry-after"], cache.failures);
      this.plugin.logger?.record("download.poll_failed", {
        status: response?.status,
        attempt: cache.failures,
        durationMs: Date.now() - cache.lastAttemptAt,
        code: "SOURCE_BACKOFF"
      });
      await this.savePoll();
      throw error;
    }
  }
  async discover(previewWork, { fast = false } = {}) {
    const url = this.plugin.rssDownloads.source(),
      sourceHash = crypto.createHash("sha256").update(url).digest("hex");
    this.progress = "读取订阅资源";
    this.changed();
    let items,
      remoteAvailable = true;
    this.warning = "";
    try {
      items = await this.readFeed(url, sourceHash);
      if (items === null) {
        items = [];
        remoteAvailable = false;
        this.warning = "资源源站正在等待重试，当前保留已保存资源";
      }
    } catch (error) {
      remoteAvailable = false;
      if (this.data.sourceHash === sourceHash && Object.keys(this.data.resources).length) items = [];
      else {
        const c = this.plugin.qbitClient();
        await c.login();
        const tree = await c.json("rss/items?withData=true"),
          feed = require("./qbit-rss").findFeed(tree, url);
        if (!Array.isArray(feed?.articles) || !feed.articles.length) throw error;
        items = feed.articles.map(a => M.resource({ title: a.title, downloadUrl: a.torrentURL, episodePage: a.link }));
      }
      this.warning = "订阅更新暂时失败，本轮保留资源目录并继续核对文件与任务，后续会重试更新";
    }
    if (items.length > 2000) throw new LibraryError("订阅资源数量异常，已停止更新");
    let cursor = 0,
      done = 0;
    const enriched = items.map(r => ({
      ...this.data.resources[r.id],
      ...r,
      workId: this.data.resources[r.id]?.workId || null,
      workName: this.data.resources[r.id]?.workName || ""
    }));
    const fetchNext = async () => {
      while (cursor < enriched.length) {
        const item = enriched[cursor++];
        if (!item.workId && remoteAvailable) {
          try {
            Object.assign(item, M.parseEpisode(await this.text(item.episodePage)));
          } catch (e) {
            if (this.disposed) throw e;
          }
        }
        this.progress = `识别资源 ${++done} / ${items.length}`;
        this.changed();
      }
    };
    await Promise.all([fetchNext(), fetchNext()]);
    this.guard();
    const changed = M.changedItems(this.data, enriched);
    this.feedChanged = changed.map(r => r.id);
    if (changed.length || this.data.sourceHash !== sourceHash)
      await this.store.update(data => {
        if (data.sourceHash && data.sourceHash !== sourceHash)
          for (const w of Object.values(data.works)) w.rules.enabled = false;
        data.sourceHash = sourceHash;
        M.merge(data, changed, this.root);
        if (remoteAvailable) data.discoveredAt = new Date().toISOString();
      });
    this.discoveryRemoteAvailable = remoteAvailable || this.poll.data.connectionFailed === true;
    if (this.discoveryRemoteAvailable && !fast)
      await this.discoverWorks(
        Object.values(this.data.works)
          .filter(w => w.rules.enabled || w.id === previewWork)
          .map(w => w.id)
      );
    this.changed();
    return items.length;
  }
  async discoverWorks(ids) {
    const works = [...new Set(ids)].map(id => this.data.works[id]).filter(Boolean);
    let cursor = 0;
    const next = async () => {
      while (cursor < works.length) {
        const work = works[cursor++];
        this.guard();
        this.progress = `核对 ${work.name} 的远端资源`;
        this.changed();
        try {
          const doc = await this.text(M.publicUrl(`/Home/Bangumi/${work.id}`, "work")),
            extra = M.parseWork(doc, work),
            changed = M.changedItems(this.data, extra),
            bangumiId = M.parseBangumiId(doc);
          if (changed.length || (bangumiId && bangumiId !== work.rules.bangumiId))
            await this.store.update(data => {
              M.merge(data, changed, this.root);
              if (bangumiId && data.works[work.id]) data.works[work.id].rules.bangumiId = bangumiId;
            });
        } catch (e) {
          if (this.disposed || this.plugin.unloaded) throw e;
          this.error = "部分作品的远端列表暂不可用，已保留上次资源目录";
        }
      }
    };
    await Promise.all([next(), next()]);
    await this.resolveFolders(works.map(w => w.id));
  }
  // 自动 / 待命名的作品按 [字幕组] Bangumi中文名 重新生成目录；已有任务的自动目录固定为已确认，不再随规则变化。
  async resolveFolders(ids) {
    for (const id of new Set(ids)) {
      const work = this.data.works[id];
      if (!work || !["auto", "pending"].includes(work.rules.folderSource)) continue;
      const used = Object.values(this.data.resources).some(r => r.workId === id && this.data.ledger[r.id]?.owned);
      let next;
      if (used && work.rules.folderSource === "auto") next = { folderSource: "confirmed", folderIssue: undefined, folderCandidate: undefined };
      else {
        let title = "";
        if (work.rules.bangumiId && work.rules.group) {
          if (!this.titles.has(work.rules.bangumiId)) {
            // 请求失败只是暂时取不到，保持原状态等下次重试；只有中文名确实为空才转待命名。
            try {
              this.titles.set(work.rules.bangumiId, String((await this.plugin.bangumiChineseName?.(work.rules.bangumiId)) || ""));
            } catch {
              continue;
            }
          }
          title = this.titles.get(work.rules.bangumiId) || "";
        }
        const auto = M.autoFolder(work, { title, root: this.root, works: this.data.works });
        next = auto.issue
          ? { folderSource: "pending", folderIssue: auto.issue, folderCandidate: auto.name || undefined }
          : { folderSource: "auto", folderIssue: undefined, folderCandidate: undefined, folder: path.join(this.root, auto.name) };
      }
      if (Object.entries(next).every(([key, value]) => work.rules[key] === value)) continue;
      this.guard();
      // 等待中文名期间规则可能已被保存或重算；依据的字段变了就放弃这次结果，由后一次计算负责。
      await this.store.update(data => {
        const rules = data.works[id]?.rules;
        if (!rules || ["folderSource", "group", "bangumiId", "folder"].some(key => rules[key] !== work.rules[key])) return;
        for (const [key, value] of Object.entries(next)) if (value === undefined) delete rules[key]; else rules[key] = value;
      });
    }
    this.changed();
  }
  // 用户在命名弹窗中确认的目录。
  async confirmFolder(id, name) {
    if (this.blocked || this.disposed || this.plugin.unloaded) throw new LibraryError(this.blocked || "下载管理已停止");
    const work = this.data.works[id];
    if (!work) throw new LibraryError("作品不存在，请刷新后重试");
    const folder = M.namedFolder(work, name, { root: this.root, works: this.data.works });
    await this.store.update(data => {
      const rules = data.works[id]?.rules;
      if (!rules) throw new LibraryError("作品不存在，请刷新后重试");
      M.namedFolder(data.works[id], name, { root: this.root, works: data.works });
      Object.assign(rules, { folder, folderSource: "confirmed" });
      delete rules.folderIssue;
      delete rules.folderCandidate;
    });
    this.changed();
    if (this.data.works[id].rules.enabled && this.plugin.settings.autoDownloads !== false && !this.disposed && !this.plugin.unloaded) {
      this.pendingWorks.add(id);
      if (!this.running) this.request({ quiet: true, discover: false }).catch(() => {});
    }
  }
  async saveRules(id, name, rules, { download = true } = {}) {
    if (this.blocked || this.disposed || this.plugin.unloaded) throw new LibraryError(this.blocked || "下载管理已停止");
    const snapshot = JSON.parse(JSON.stringify(rules));
    M.validateRules(snapshot);
    if (typeof name !== "string" || !name.trim() || name.length > 300) throw new LibraryError("请输入有效作品名称");
    await this.store.update(data => {
      const w = data.works[id];
      if (!w) throw new LibraryError("作品不存在，请刷新后重试");
      w.name = name.trim();
      const merged = M.mergeFolderFields(snapshot, w.rules);
      M.validateRules(merged);
      // 自定义路径同样不能与其他作品的目录撞名；目录没改时不重复拦截已有数据。
      if ((merged.folderSource || "custom") === "custom" && !M.samePath(merged.folder, w.rules.folder)) {
        const conflict = M.folderConflict(merged.folder, { ...w, rules: merged }, data.works);
        if (conflict) throw new LibraryError(`下载目录${conflict}`);
      }
      w.rules = merged;
      for (const r of Object.values(data.resources).filter(r => r.workId === id))
        if (data.ledger[r.id]) Object.assign(data.ledger[r.id], { nextRetry: null, error: "", attempts: 0 });
    });
    // 还没识别 Bangumi 条目的作品先读一次番组页，避免等到下一轮完整发现才能自动命名。
    const saved = this.data.works[id];
    if (saved?.rules.folderSource === "pending" && !saved.rules.bangumiId) {
      try {
        await this.discoverWorks([id]);
      } catch {}
    } else await this.resolveFolders([id]);
    this.changed();
    if (download && this.plugin.settings.autoDownloads !== false && !this.disposed && !this.plugin.unloaded) {
      this.pendingWorks.add(id);
      if (!this.running) this.request({ quiet: true, discover: false }).catch(() => {});
    }
  }
  async readTorrent(resource) {
    const response = await this.publicRequest(resource.downloadUrl, true);
    if (response.status !== 200 || !response.base64) throw new LibraryError("种子文件读取失败，请稍后重试");
    const bytes = Buffer.from(response.base64, "base64"), manifest = M.torrentManifest(bytes);
    if (manifest.hash !== resource.id) throw new LibraryError("种子标识核对失败，已停止此资源");
    this.verifiedTorrent = { id: resource.id, bytes };
    return manifest;
  }
  async manifest(resource) {
    if (resource.manifest) return resource.manifest;
    const manifest = await this.readTorrent(resource);
    await this.store.update(data => {
      data.resources[resource.id].manifest = manifest;
    });
    return manifest;
  }
  async rowState(row, tasks, client) {
    if (row.reason !== "eligible") return { ...row, status: row.reason };
    const r = row.resource,
      ledger = this.data.ledger[r.id],
      task = tasks.find(t => t.hash?.toLowerCase() === r.id || t.infohash_v1?.toLowerCase() === r.id);
    if (task) {
      const files = await client.json(`torrents/files?hash=${r.id}`);
      if (!Array.isArray(files) || !files.length) throw new LibraryError("任务文件清单暂不可用");
      const selected = files.filter(f => f.priority !== 0).map(f => ({ name: f.name, size: f.size }));
      if (!selected.length) return { ...row, status: "paused", task, detail: "此任务未选择任何文件" };
      const proof = await M.fileProof(task.save_path, selected);
      if (/checking/i.test(task.state)) return { ...row, status: "checking", task };
      if (task.progress === 1 && proof && files.filter(f => f.priority !== 0).every(f => f.progress === 1)) {
        const pending =
          ledger?.owned &&
          M.samePath(task.save_path, row.folder) &&
          String(task.tags || "")
            .split(",")
            .map(s => s.trim())
            .includes("media-library") &&
          ["adding", "configuring", "checking"].includes(ledger.phase);
        return { ...row, status: pending ? "configure" : "complete", task, proof, actualFolder: task.save_path };
      }
      if (!M.samePath(task.save_path, row.folder))
        return { ...row, status: "conflict", task, detail: "已有相同资源位于其他目录，未移动或重复添加" };
      if (
        ["adding", "configuring", "checking"].includes(ledger?.phase) &&
        String(task.tags || "")
          .split(",")
          .map(s => s.trim())
          .includes("media-library")
      )
        return { ...row, status: "configure", task };
      if (task.progress === 1 && !proof)
        return { ...row, status: ledger?.owned ? "repair" : "conflict", task, detail: "任务显示完成，但实际文件缺失" };
      return { ...row, status: /^(?:paused|stopped)/i.test(task.state) ? "paused" : "downloading", task };
    }
    if (ledger?.phase === "complete" && ledger.proof?.length) {
      let present = true;
      for (const file of ledger.proof) {
        try {
          const s = await fs.lstat(file.path);
          if (!s.isFile() || s.isSymbolicLink() || s.size !== file.size || s.mtimeMs !== file.mtimeMs) present = false;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
          present = false;
        }
      }
      if (present) return { ...row, status: "complete", proof: ledger.proof, actualFolder: ledger.actualFolder };
    }
    if (ledger?.nextRetry && Date.now() < Date.parse(ledger.nextRetry))
      return { ...row, status: "waiting", detail: ledger.error || "等待重试" };
    const manifest = await this.manifest(r),
      files = M.targetFiles(manifest, row.name),
      proof = await M.fileProof(row.folder, files);
    const destinations = files.map(f => path.resolve(row.folder, ...f.name.split("/")));
    for (const [id, entry] of Object.entries(this.data.ledger))
      if (
        id !== r.id &&
        entry.owned &&
        ["adding", "configuring", "checking", "downloading"].includes(entry.phase) &&
        entry.targets?.some(p => destinations.some(target => M.samePath(target, p)))
      )
        return { ...row, status: "conflict", detail: "目标文件已有待核对或运行中的下载意图，请调整目录或名称" };
    for (const other of tasks.filter(t => t.hash !== r.id && M.samePath(t.save_path, row.folder))) {
      if (!/^[a-f0-9]{40,64}$/i.test(other.hash || "")) continue;
      const occupied = await client.json(`torrents/files?hash=${other.hash}`);
      if (
        Array.isArray(occupied) &&
        occupied.some(f =>
          destinations.some(target => M.samePath(target, path.resolve(other.save_path, ...f.name.split("/"))))
        )
      )
        return { ...row, status: "conflict", detail: "目标文件已被另一个种子任务使用，请调整目录或名称" };
    }
    for (const [id, entry] of Object.entries(this.data.ledger))
      if (id !== r.id && entry.proof?.some(f => destinations.some(target => M.samePath(target, f.path)))) {
        let occupied = false;
        for (const f of entry.proof) {
          try {
            if ((await fs.lstat(f.path)).isFile()) occupied = true;
          } catch (error) {
            if (error.code !== "ENOENT") throw error;
          }
        }
        if (occupied) return { ...row, status: "conflict", detail: "目标文件属于另一份已记录资源，请调整目录或名称" };
      }
    if (proof && ledger?.phase === "complete" && JSON.stringify(proof) === JSON.stringify(ledger.proof))
      return { ...row, status: "complete", proof };
    if (!ledger?.owned)
      for (const file of files) {
        try {
          const s = await fs.lstat(path.join(row.folder, ...file.name.split("/")));
          if (!s.isFile() || s.isSymbolicLink() || s.size !== file.size)
            return { ...row, status: "conflict", detail: "目标目录已有同名但不匹配的文件，请调整目录或名称" };
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
        }
      }
    const protectedFiles = ["library.json", "history-edits.json", "downloads.json", "playback.json"].map(name =>
      path.join(this.plugin.app.vault.adapter.getBasePath(), "AnimeStream", name)
    );
    if (files.some(f => protectedFiles.some(p => M.samePath(p, path.join(row.folder, ...f.name.split("/"))))))
      throw new LibraryError("下载路径与媒体库数据文件冲突");
    return { ...row, status: proof ? "verify" : "missing", manifest, files, localFiles: !!proof };
  }
  async ledger(id, change) {
    this.guard();
    await this.store.update(data => {
      data.ledger[id] = { ...data.ledger[id], ...change, updatedAt: new Date().toISOString() };
    });
  }
  async mutate(client, route, params, work, rules) {
    this.guard(work, rules);
    if (client.downloadIdentity && client.downloadIdentity !== this.plugin.qbitSettingsIdentity?.())
      throw new LibraryError("下载连接配置已变化，请重新比对");
    return client.request(route, params);
  }
  async ensureSharing(task, client, work, rules) {
    const id = task.hash?.toLowerCase(),
      entry = this.data.ledger[id];
    if (
      !entry?.owned ||
      !M.samePath(task.save_path, entry.folder) ||
      !String(task.tags || "")
        .split(",")
        .map(s => s.trim())
        .includes("media-library")
    )
      return task;
    const limits = shareLimits(task, client.downloadShareDefaults);
    if (sharingMatches(task, limits)) return task;
    await this.mutate(client, "torrents/setShareLimits", { hashes: id, ...limits }, work, rules);
    for (let attempt = 0; attempt < 8; attempt++) {
      this.guard(work, rules);
      const actual = (await client.json(`torrents/info?hashes=${id}`)).find(t => t.hash?.toLowerCase() === id);
      if (actual && sharingMatches(actual, limits)) return actual;
      if (attempt < 7) await this.sleep(200);
    }
    throw new LibraryError("做种设置核对失败，任务暂不启动，下次重试");
  }
  async add(row, client, work, rules) {
    if (this.poll.data.retryUntil > Date.now() && !this.poll.data.connectionFailed) throw new LibraryError("资源源站暂时不可用，等待重试后再添加下载");
    const r = row.resource;
    if (this.verifiedTorrent?.id !== r.id) await this.readTorrent(r);
    const torrent = this.verifiedTorrent.bytes;
    await this.ledger(r.id, {
      phase: "adding",
      owned: true,
      folder: row.folder,
      name: row.name,
      targets: row.files.map(f => path.resolve(row.folder, ...f.name.split("/"))),
      hasLocal: row.localFiles,
      attempts: this.data.ledger[r.id]?.attempts || 0
    });
    this.guard(work, rules);
    await fs.mkdir(row.folder, { recursive: true });
    const response = await this.mutate(
      client,
      "torrents/add",
      {
        torrents: torrent,
        savepath: row.folder,
        stopped: "true",
        stopCondition: "None",
        autoTMM: "false",
        contentLayout: "Original",
        tags: "media-library",
        ...shareLimits(null, client.downloadShareDefaults),
        ...(row.name ? { rename: row.name } : {})
      },
      work,
      rules
    );
    if (!["", "Ok."].includes(response.text.trim()))
      throw new LibraryError("qBittorrent未接受此资源，稍后会先核对任务再重试");
    let task;
    for (let i = 0; i < 12; i++) {
      this.guard(work, rules);
      task = (await client.json(`torrents/info?hashes=${r.id}`)).find(t => t.hash?.toLowerCase() === r.id);
      if (task) break;
      await this.sleep(500);
    }
    if (!task) throw new LibraryError("任务尚未返回，已保留待核对记录，后续先查询再重试");
    await this.configure({ ...row, task }, client, work, rules);
  }
  async configure(row, client, work, rules) {
    const r = row.resource,
      task = row.task,
      ledger = this.data.ledger[r.id];
    if (
      !M.samePath(task.save_path, row.folder) ||
      !String(task.tags || "")
        .split(",")
        .map(s => s.trim())
        .includes("media-library")
    )
      throw new LibraryError("现有任务位置或归属不同，未修改该任务");
    await this.ensureSharing(task, client, work, rules);
    const files = await client.json(`torrents/files?hash=${r.id}`);
    if (!Array.isArray(files) || !files.length) throw new LibraryError("等待任务文件清单，下次将继续配置");
    await this.ledger(r.id, { phase: "configuring" });
    if (row.name) {
      const manifest = await this.manifest(r),
        targets = M.targetFiles(manifest, row.name);
      if (manifest.multi) {
        const currentRoot = files[0].name.split("/")[0];
        if (currentRoot !== row.name)
          await this.mutate(
            client,
            "torrents/renameFolder",
            { hash: r.id, oldPath: currentRoot, newPath: row.name },
            work,
            rules
          );
      } else if (files[0].name !== targets[0].name)
        await this.mutate(
          client,
          "torrents/renameFile",
          { hash: r.id, oldPath: files[0].name, newPath: targets[0].name },
          work,
          rules
        );
      const actual = await client.json(`torrents/files?hash=${r.id}`);
      if (actual.length !== targets.length || actual.some((f, i) => f.name !== targets[i].name))
        throw new LibraryError("任务文件名核对失败，任务保持停止");
    }
    if (ledger?.phase === "checking") {
      await this.mutate(client, "torrents/start", { hashes: r.id }, work, rules);
      await this.ledger(r.id, { phase: "downloading", nextRetry: null, error: "", attempts: 0 });
    } else if (ledger?.hasLocal) {
      await this.mutate(client, "torrents/recheck", { hashes: r.id }, work, rules);
      await this.ledger(r.id, { phase: "checking", nextRetry: null, error: "" });
    } else {
      await this.mutate(client, "torrents/start", { hashes: r.id }, work, rules);
      await this.ledger(r.id, { phase: "downloading", nextRetry: null, error: "", attempts: 0 });
    }
  }
  async reconcile({ apply = true, override, workId, inspect = false, resourceIds } = {}) {
    if (apply && inspect) throw new LibraryError("状态检查不能同时执行下载");
    const subset = resourceIds == null ? null : new Set(resourceIds),
      works = Object.values(this.data.works)
        .filter(w => !workId || w.id === workId)
        .map(w => (override?.id === w.id ? { ...w, name: override.name, rules: override.rules } : w)),
      all = works.flatMap(w =>
        M.choices(this.data, w)
          .filter(row => !subset || subset.has(row.resource.id))
          .map(row => ({ ...row, work: w }))
      ),
      eligible = all.some(r => r.reason === "eligible" || (inspect && M.matchesFilters(r.resource, r.work.rules)));
    let client,
      tasks = [];
    if (eligible) {
      client = this.plugin.qbitClient();
      client.downloadIdentity = this.plugin.qbitSettingsIdentity?.();
      await client.login();
      const rules = await client.json("rss/rules"),
        legacy = rules["media-library-mikan"];
      if (legacy?.enabled && apply) {
        this.guard();
        await client.request("rss/setRule", {
          ruleName: "media-library-mikan",
          ruleDef: JSON.stringify({ ...legacy, enabled: false })
        });
      }
      tasks = await client.json("torrents/info");
      if (!Array.isArray(tasks)) throw new LibraryError("下载任务列表无效");
      client.downloadShareDefaults = await client.json("app/preferences");
    }
    const rows = [];
    for (const input of all) {
      this.guard();
      const rules = JSON.stringify(input.work.rules);
      let row;
      try {
        const probe = inspect && M.matchesFilters(input.resource, input.work.rules);
        row = await this.rowState(probe ? { ...input, reason: "eligible" } : input, tasks, client);
        if (probe) {
          row.reason = input.reason;
          row.inspected = true;
        }
        rows.push(row);
        if (apply && row.task) row.task = await this.ensureSharing(row.task, client, input.work, rules);
        if (apply && ["missing", "verify", "configure", "repair"].includes(row.status)) {
          if (row.status === "repair") {
            await this.mutate(client, "torrents/recheck", { hashes: row.resource.id }, input.work, rules);
            await this.ledger(row.resource.id, { phase: "checking", hasLocal: true });
            row.status = "checking";
          } else if (row.status === "missing" || row.status === "verify") {
            await this.add(row, client, input.work, rules);
            row.status = this.data.ledger[row.resource.id].phase;
          } else {
            await this.configure(row, client, input.work, rules);
            row.status = this.data.ledger[row.resource.id].phase;
          }
          tasks = await client.json("torrents/info");
          if (row.proof && row.task?.progress === 1) {
            const files = await client.json(`torrents/files?hash=${row.resource.id}`);
            row.proof = await M.fileProof(
              row.task.save_path,
              files.filter(f => f.priority !== 0)
            );
            if (row.proof) row.status = "complete";
          }
        }
        if (row.status === "complete" && apply)
          await this.ledger(row.resource.id, {
            phase: "complete",
            proof: row.proof,
            actualFolder: row.actualFolder || row.folder,
            error: "",
            attempts: 0,
            nextRetry: null
          });
      } catch (error) {
        if (this.disposed) throw error;
        const message = error instanceof LibraryError ? error.message : "资源处理失败，请检查目录权限或网络";
        row = { ...input, status: "failed", detail: message };
        if (!rows.some(r => r.resource.id === row.resource.id)) rows.push(row);
        else
          Object.assign(
            rows.find(r => r.resource.id === row.resource.id),
            row
          );
        if (apply) {
          const attempts = (this.data.ledger[input.resource.id]?.attempts || 0) + 1;
          await this.ledger(input.resource.id, {
            error: message,
            attempts,
            nextRetry: new Date(
              Math.max(
                this.poll.data.retryUntil || 0,
                Date.now() + Math.min(30 * 60000, 30000 * 2 ** Math.min(6, attempts - 1))
              )
            ).toISOString()
          });
        }
      }
    }
    if (!workId && !subset)
      for (const r of Object.values(this.data.resources).filter(r => !r.workId))
        rows.push({ resource: r, status: "unresolved", reason: "unresolved" });
    this.rows = subset
      ? [...this.rows.filter(r => !subset.has(r.resource.id)), ...rows]
      : workId
        ? [...this.rows.filter(r => r.resource.workId !== workId), ...rows]
        : rows;
    this.changed();
    return rows;
  }
  request(options = {}) {
    if (this.running) return this.running;
    const nextRunBefore = this.nextRun;
    this.feedChanged = [];
    this.runRetryUntil = 0;
    this.warning = "";
    const changedWorks = options.preview === true ? [] : [...this.pendingWorks];
    if (options.preview !== true) this.pendingWorks.clear();
    this.automatic = options.quiet === true && options.preview !== true;
    this.authBlocked = false;
    this.running = (async () => {
      await Promise.resolve();
      this.error = "";
      this.changed();
      try {
        this.guard();
        if (options.discover !== false) {
          if (options.workId) await this.discoverWorks([options.workId]);
          else {
            await this.discover(options.override?.id, { fast: true });
            if (!options.fast && options.preview !== true && this.feedChanged?.length)
              await this.reconcile({ resourceIds: this.feedChanged });
            if (!options.fast && this.discoveryRemoteAvailable)
              await this.discoverWorks(
                Object.values(this.data.works)
                  .filter(w => w.rules.enabled)
                  .map(w => w.id)
              );
          }
        } else if (changedWorks.length)
          await this.discoverWorks(changedWorks.filter(id => this.data.works[id]?.rules.enabled));
        const due = this.dueResources(),
          ids = options.fast ? [...new Set([...(this.feedChanged || []), ...due])] : undefined;
        this.guard();
        this.progress = "读取本地文件和下载状态";
        this.changed();
        const rows = await this.reconcile({
          apply: options.preview !== true,
          override: options.override,
          workId: options.workId,
          inspect: options.preview === true && !!options.workId,
          resourceIds: ids
        });
        if (options.preview !== true && !options.fast) {
          this.poll.data.lastSweepAt = Date.now();
          await this.savePoll();
        }
        this.lastRun = new Date().toISOString();
        if (!options.quiet && (this.error || this.warning))
          this.plugin.notify(this.error || this.warning, !!this.error);
        return rows;
      } catch (error) {
        this.runRetryUntil = Date.now() + 60000;
        this.error = error instanceof LibraryError ? error.message : "下载状态更新失败，已保留设置和队列，稍后重试";
        this.authBlocked = /HTTP (?:401|403)|密钥|钥匙串|密码/.test(this.error);
        this.plugin.logger?.record("download.failed", { code: this.authBlocked ? "AUTH_BLOCKED" : "RECONCILE_FAILED" });
        if (!options.quiet) this.plugin.notify(this.error, true);
        throw new LibraryError(this.error);
      } finally {
        this.running = null;
        this.progress = "";
        this.changed();
        if (
          this.pendingWorks.size &&
          !this.authBlocked &&
          !this.disposed &&
          !this.stopped &&
          !this.plugin.unloaded &&
          this.plugin.settings.autoDownloads !== false
        )
          this.request({ quiet: true, discover: false }).catch(() => {});
        else this.schedule(options.preview ? { deadline: nextRunBefore } : undefined);
      }
    })();
    return this.running;
  }
  start() {
    this.stopped = false;
    if (this.plugin.settings.autoDownloads !== false && this.plugin.settings.mikanRssSecret) {
      const p = this.smartPlan,
        fast = p.mode === "watch" || p.mode === "late" || p.nextTransition - Date.now() < 5 * 60000;
      this.request({ quiet: true, fast }).catch(() => {});
    }
  }
  dueResources() {
    const now = Date.now();
    return Object.entries(this.data.ledger)
      .filter(([, l]) =>
        l.nextRetry
          ? Date.parse(l.nextRetry) <= now
          : ["adding", "configuring", "checking", "downloading"].includes(l.phase)
      )
      .map(([id]) => id);
  }
  sourceNextAt(now = Date.now()) {
    const plan = S.plan(this.data, now, {
        ordinaryMinutes: this.plugin.settings.downloadIntervalMinutes,
        smart: this.plugin.settings.smartDownloads !== false
      }),
      cache = this.poll.data,
      last = cache.lastSuccessAt || Date.parse(this.data.discoveredAt) || 0;
    let next = cache.failures ? cache.retryUntil || now : last + plan.intervalMs;
    if (!cache.failures) next = Math.min(next, plan.nextTransition);
    if (cache.retryUntil > now) next = Math.max(next, cache.retryUntil);
    return Math.max(now, next);
  }
  schedule({ deadline } = {}) {
    clearTimeout(this.timer);
    if (this.authBlocked || this.disposed || this.stopped || this.plugin.settings.autoDownloads === false) return;
    const active = new Set(
      Object.values(this.data.works).flatMap(w =>
        M.choices(this.data, w)
          .filter(r => r.reason === "eligible")
          .map(r => r.resource.id)
      )
    );
    const records = Object.entries(this.data.ledger)
      .filter(([id]) => active.has(id))
      .map(([, v]) => v);
    const pending = records.some(
      l =>
        ["adding", "configuring", "checking"].includes(l.phase) &&
        (!l.nextRetry || Date.parse(l.nextRetry) <= Date.now())
    );
    const tracking = records.some(l => l.phase === "downloading" && !l.nextRetry);
    const retries = records.filter(l => l.nextRetry).map(l => Math.max(10000, Date.parse(l.nextRetry) - Date.now()));
    const ordinary = Math.max(1, Math.min(120, +this.plugin.settings.downloadIntervalMinutes || 30)) * 60000;
    let delay = this.error
      ? Math.min(60000, ordinary)
      : Math.min(ordinary, pending ? 15000 : tracking ? 30000 : ordinary, ...retries);
    const now = Date.now(),
      plan = this.smartPlan,
      sourceAt = this.sourceNextAt(now),
      watchSoon = plan.mode === "watch" || plan.mode === "late" || plan.nextTransition - now < 5 * 60000;
    const cacheFallback = this.poll.data.connectionFailed === true;
    const sweepAt = (this.poll.data.lastSweepAt || 0) + ordinary;
    delay = Math.min(delay, Math.max(1000, sourceAt - now), watchSoon && !cacheFallback ? ordinary : Math.max(1000, sweepAt - now));
    if (deadline && Number.isFinite(Date.parse(deadline)))
      delay = Math.min(delay, Math.max(1000, Date.parse(deadline) - Date.now()));
    delay = Math.max(1000, Math.min(2147483647, delay), Math.max(0, (this.runRetryUntil || 0) - Date.now()));
    this.nextRun = new Date(Date.now() + delay).toISOString();
    this.timer = setTimeout(() => {
      const now = Date.now(),
        plan = this.smartPlan,
        watchSoon = plan.mode === "watch" || plan.mode === "late" || plan.nextTransition - now < 5 * 60000,
        sweepDue = (!watchSoon || this.poll.data.connectionFailed === true) && now >= (this.poll.data.lastSweepAt || 0) + ordinary,
        discover = now >= this.sourceNextAt(now) || (sweepDue && this.poll.data.connectionFailed === true);
      this.request({ quiet: true, discover, fast: !sweepDue }).catch(() => {});
    }, delay);
    this.timer.unref?.();
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.pendingWorks.clear();
    this.listeners.clear();
  }
}
module.exports = { DownloadEngine, LABELS, shareLimits };
