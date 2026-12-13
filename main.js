"use strict";

const Obsidian = require("obsidian");
const { Plugin, PluginSettingTab, Setting, SecretComponent, Modal, Notice, MarkdownRenderer, parseYaml, getFrontMatterInfo } = Obsidian;
const path = require("node:path");
const fs = require("node:fs/promises");
let C;

const DEFAULTS = {
  username: "", autoPull: true, intervalMinutes: 30, qbitUrl: "",
  qbitUsername: "", downloadRoot: "", resourceFolder: "", rulePrefix: "media-library-",
  bangumiSecret: "bangumi-ack", qbitSecret: "",
  qbitAuthMode: "password", qbitApiKeySecret: "", qbitTimeoutSeconds: 10,
  mikanRssSecret: "",
  autoDownloads: true, downloadIntervalMinutes: 30, smartDownloads: true,
  debugLogging: true, bangumiTimeoutSeconds: 30, coverCache: true, qbitUpgradeReminder: true
};

function localFields(fm) {
  return { status: fm.status, score: fm.score, watched_episode_ids: fm.watched_episode_ids,
    ...(C.mediaInfo(fm).id === 1 ? { chapters_read: fm.chapters_read, volumes_read: fm.volumes_read } : {}) };
}

function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

class MediaLibrary extends Plugin {
  async onload() {
    const corePath = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "core.js");
    const nodeRequire = require("node:module").createRequire(corePath);
    delete nodeRequire.cache[nodeRequire.resolve("./bangumi-policy")];
    delete nodeRequire.cache[nodeRequire.resolve(corePath)];
    C = nodeRequire(corePath);
    this.core = C;
    for (const [name, field] of [["activity-detail.js", "activityDetail"], ["timeline.js", "timeline"], ["heatmap-ui.js", "heatmapUi"],
      ["debug-log.js", "debugModule"], ["network.js", "networkModule"], ["debug-ui.js", "debugUi"],
      ["cover-cache.js", "coverModule"], ["cover-ui.js", "coverUi"],
      ["data-root-migration.js", "dataRootMigration"], ["library-store.js", "storeModule"], ["subject-info.js", "subjectInfoModule"], ["library-migration.js", "migrationModule"], ["dashboard-storage.js", "dashboardStorage"],
      ["episode-airing.js", "episodeAiring"], ["collection-data.js", "collectionData"], ["broadcast.js", "broadcastModule"], ["broadcast-ui.js", "broadcastUi"],
      ["episode-menu.js", "episodeMenu"], ["settings-actions.js", "settingsActions"],
      ["history-time.js", "historyTime"], ["history-store.js", "historyModule"], ["completion-history.js", "completionHistory"], ["history-ui.js", "historyUi"],
      ["history-links.js", "historyLinks"], ["qbit-settings.js", "qbitSettings"], ["qbit-rss.js", "qbitRssModule"], ["qbit-upgrade.js", "qbitUpgradeModule"],
      ["download-model.js", "downloadModel"], ["download-scheduler.js", "downloadScheduler"], ["download-engine.js", "downloadEngine"], ["download-folders.js", "downloadFolders"], ["download-ui.js", "downloadUi"], ["playback.js", "playbackModule"], ["playback-ui.js", "playbackUi"]]) {
      const modulePath = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, name);
      delete nodeRequire.cache[nodeRequire.resolve(modulePath)];
      this[field] = nodeRequire(modulePath);
    }
    this.activityCache = { version: 1, accounts: {}, bindings: {} };
    this.activityPath = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "activity-cache.json");
    this.activitySaves = Promise.resolve();
    this.activityRunning = false;
    this.activityError = "";
    if (this.app.vault.adapter.exists) {
      try { this.activityCache = this.timeline.validateCache(JSON.parse(await fs.readFile(this.activityPath, "utf8"))); }
      catch (e) { if (e.code !== "ENOENT") this.activityCacheError = "时光胶囊缓存无法读取，已保留原文件，请检查缓存后重试"; }
    }
    this.panels = new Set();
    const uiPath = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "library-ui.js");
    delete nodeRequire.cache[nodeRequire.resolve(uiPath)];
    this.ui = nodeRequire(uiPath)(Obsidian);
    const saved = await this.loadData() || {};
    this.state = { settings: { ...DEFAULTS, ...saved.settings }, baselines: saved.baselines || {}, qbitCheck: saved.qbitCheck || null, qbitRss: saved.qbitRss || null, qbitUpgrade: saved.qbitUpgrade || {},
      libraryStorage: saved.libraryStorage || null, historyStorage: saved.historyStorage || null, historyIdentity: saved.historyIdentity || null };
    await this.prepareDashboardStorage();
    this.logger = new this.debugModule.DebugLog(path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "logs"), () => this.settings.debugLogging === true);
    const desktop = require("@electron/remote");
    this.resolveSystemProxy = target => desktop.session.defaultSession.resolveProxy(target);
    const networkPath = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "desktop-network.js");
    desktop.require(networkPath).evict();
    this.nativeNetwork = desktop.require(networkPath);
    this.qbitUpgrade = new this.qbitUpgradeModule.QbitUpgrade(this, { folder: path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "cache", "qbit-upgrade") });
    const timers = typeof window.setInterval === "function" ? window : globalThis;
    // 每分钟一次：按需自动检查更新（24 小时内最多一次，失败后至少隔 1 小时再试）并判断是否提醒升级。
    let upgradeAttempt = 0;
    const upgradeTick = () => {
      if (this.unloaded || !this.settings.qbitUrl || this.settings.qbitUpgradeReminder === false) return;
      if (Date.now() - upgradeAttempt >= 3600000 && Date.now() - Date.parse(this.state.qbitUpgrade?.checkedAt || 0) >= 24 * 3600000) {
        upgradeAttempt = Date.now();
        this.qbitUpgrade.check({ auto: true }).then(() => this.notifyQbitSettings()).catch(() => {});
      }
      this.qbitUpgrade.remind().catch(() => {});
    };
    if (typeof timers.setInterval === "function") this.registerInterval(timers.setInterval(upgradeTick, 60000));
    // 启动 30 秒后：上次升级如果在中途被打断，先恢复客户端。
    const upgradeCheck = typeof timers.setTimeout !== "function" ? null : timers.setTimeout(() => {
      if (!this.unloaded) this.qbitUpgrade.recover().catch(() => {});
    }, 30000);
    upgradeCheck?.unref?.();
    this.register?.(() => timers.clearTimeout(upgradeCheck));
    this.covers = new this.coverModule.CoverCache(path.join(this.app.vault.adapter.getBasePath(), "AnimeStream", "Covers"),
      options => this.nativeNetwork.request(options), {
        enabled: () => this.settings.coverCache !== false,
        log: (event, fields) => this.logger.record(event, fields),
        rename: async (from, to) => {
          const root = this.app.vault.adapter.getBasePath();
          const relative = file => path.relative(root, file).replace(/\\/g, "/");
          const entry = this.app.vault.getAbstractFileByPath?.(relative(from));
          if (entry) await this.app.vault.rename(entry, relative(to));
          else await fs.rename(from, to);
        }
      });
    this.bangumiTransport = this.networkModule.createBangumiTransport(options => this.nativeNetwork.request(options), {
      log: (event, fields) => this.logger.record(event, fields),
      getTimeout: () => Math.max(5, Math.min(120, Number(this.settings.bangumiTimeoutSeconds) || 30)) * 1000
    });
    this.broadcast = new this.broadcastModule.BroadcastService(path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "cache", "broadcast.json"), this.bangumiTransport, {
      onChange: () => this.notifyBroadcast(),
      log: (event, fields) => this.logger.record(event, fields)
    });
    await this.broadcast.load();
    this.logger.record("plugin.loaded", { version: this.manifest.version || "development", sessionId: this.bangumiTransport.sessionId });
    const downloadRoot = path.join(this.app.vault.adapter.getBasePath(), "AnimeStream");
    if (this.settings.downloadRoot && this.settings.downloadRoot !== downloadRoot && !this.settings.previousDownloadRoot) {
      this.settings.previousDownloadRoot = this.settings.downloadRoot;
    }
    this.settings.downloadRoot = downloadRoot;
    this.renderDebugSettings = (el, host = this) => this.debugUi.renderSettings(el, host, { Setting, Notice });
    this.renderCoverSettings = (el, host = this) => this.coverUi.renderSettings(el, host, { Setting, Notice });
    this.renderLibraryActions = (el, host = this) => this.settingsActions.render(el, host, { Setting });
    this.renderQbitSettings = (el, host = this) => this.qbitSettings.renderSettings(el, host, { Setting, SecretComponent });
    this.renderQbitUpgrade = (el, host = this) => this.qbitSettings.renderUpgrade(el, host, { Setting });
    this.rssDownloads = new this.qbitRssModule.MikanRss(this);
    this.busy = false;
    this.unloaded = false;
    this.saves = Promise.resolve();
    this.library = this.createLibraryStore();
    if (!await this.library.load()) {
      if (this.state.libraryStorage === 1) throw new C.LibraryError("媒体库数据文件缺失，已停止同步。请从本地 Git 或备份恢复“AnimeStream/library.json”后重载插件");
      await this.migrationModule.migrate(this, await this.legacyEntries());
    } else await this.migrationModule.finish(this);
    if (this.state.libraryStorage !== 1) { this.state.libraryStorage = 1; await this.save(); }
    this.history = this.createHistoryStore();
    this.historyError = "";
    try {
      if (await this.history.load()) {
        const account = this.historyAccount(), identity = account ? { username: this.settings.username, uid: account.uid, offset: account.offset } : this.state.historyIdentity;
        if (this.state.historyStorage !== 1 || !same(identity, this.state.historyIdentity)) {
          this.state.historyStorage = 1; this.state.historyIdentity = identity; await this.save();
        }
      }
    } catch (e) { this.historyError = e instanceof C.LibraryError ? e.message : "活动修正文件读取失败，已停止活动编辑，请检查访问权限后重载插件"; }
    this.parseDownloadDocument = (text, type) => new DOMParser().parseFromString(text, type);
    this.downloads = new this.downloadEngine.DownloadEngine(this);
    try { await this.downloads.load(); } catch (error) { this.downloads.blocked = error.message; this.downloads.error = error.message; }
    this.Modal = Modal;
    this.playback = new this.playbackModule.Playback(this, path.join(this.app.vault.adapter.getBasePath(), "AnimeStream", "playback.json"), { Modal });
    try { await this.playback.load(); } catch (error) { this.playback = null; this.notify(error.message, true); }
    this.subjectInfo = new this.subjectInfoModule.SubjectInfo(path.join(this.app.vault.adapter.getBasePath(), "AnimeStream", "subject-info.json"));
    await this.retireDashboardFiles();
    await this.covers.renameKnown(this.library.list()).catch(() => this.logger.record("cover.failed", { code: "CACHE_RENAME" }));
    this.registerView("media-library-view", leaf => new this.ui.LibraryView(leaf, this));
    this.status = this.addStatusBarItem();
    this.status.setText(this.settings.username ? `AnimeStream · 已载入 ${this.library.list().length} 条` : "AnimeStream · 待配置");
    this.addSettingTab(new LibrarySettings(this.app, this));
    this.addRibbonIcon("library", "打开 AnimeStream", () => this.openHome());
    // Obsidian consumes `vault` while routing the URI before invoking the plugin.
    this.registerObsidianProtocolHandler(this.historyLinks.ACTION, params => this.openHistoryLink({ vault: this.app.vault.getName(), ...params }).catch(e => {
      this.notify(e instanceof C.LibraryError ? e.message : "核对链接无法打开，请重新生成清单或检查本地活动数据", true);
    }));
    this.addCommand({ id: "home", name: "打开 AnimeStream", callback: () => this.openHome() });
    this.addCommand({ id: "subject", name: "打开当前条目的进度面板", callback: () => this.run(async () => {
      const note = await this.currentNote();
      await this.openHome(note.fm.bgm_id);
    }) });
    this.addCommand({ id: "guide", name: "打开使用指南", callback: () => this.openGuide() });
    this.addCommand({ id: "debug-test", name: "测试 Bangumi 连接并记录诊断", callback: () => this.run(() => this.testBangumiConnection()) });
    this.addCommand({ id: "debug-folder", name: "打开本地调试日志目录", callback: () => this.run(() => this.openDebugFolder()) });
    this.addCommand({ id: "sync-all", name: "双向同步 Bangumi", callback: () => this.run(() => this.syncAll(true)) });
    this.addCommand({ id: "pull", name: "刷新 Bangumi（保留待回写修改）", callback: () => this.run(() => this.syncAll(false)) });
    this.addCommand({ id: "activity-refresh", name: "刷新时光胶囊活动（继续历史补拉）", callback: () => this.refreshActivity() });
    this.addCommand({ id: "activity-rebuild", name: "重新核对全部时光胶囊历史", callback: () => this.refreshActivity({ full: true }) });
    this.addCommand({ id: "resolve", name: "解决当前条目的同步冲突", callback: () => this.run(() => this.resolveConflict()) });
    this.app.workspace.onLayoutReady(() => {
      this.downloads.start();
      this.configureTimer();
      if (this.settings.username && this.settings.autoPull) this.run(() => this.syncAll(false), true);
      if (this.settings.username) this.refreshActivity({ quiet: true });
    });
  }
  onunload() {
    this.unloaded = true;
    this.logger?.record("plugin.unloaded");
    this.covers?.dispose();
    this.broadcast?.dispose();
    this.downloads?.dispose();
    if (this.activityRun) this.activityRun.cancelled = true;
    if (this.activityRefreshTimer) window.clearTimeout(this.activityRefreshTimer);
    this.activitySettingsViews?.clear();
    this.broadcastSettingsViews?.clear();
    this.qbitSettingsViews?.clear();
    for (const panel of this.panels) panel.dispose();
    this.panels.clear();
  }
  get settings() { return this.state.settings; }
  async prepareDashboardStorage() { await this.dataRootMigration.migrate(this); return this.dashboardStorage.relocate(this.app.vault.adapter.getBasePath(), this.manifest.dir); }
  retireDashboardFiles() { return this.dashboardStorage.retire(this); }
  createLibraryStore() { return new this.storeModule.LibraryStore(path.join(this.app.vault.adapter.getBasePath(), "AnimeStream", "library.json")); }
  createHistoryStore() {
    return new this.historyModule.HistoryStore(path.join(this.app.vault.adapter.getBasePath(), "AnimeStream", "history-edits.json"), { required: this.state.historyStorage === 1 });
  }
  historyAccount() {
    const source = this.activityAccount();
    if (source) return source;
    const identity = this.state.historyIdentity;
    return identity?.username === this.settings.username ? { uid: identity.uid, offset: identity.offset, events: {}, complete: false } : null;
  }
  async refreshHistory() {
    try {
      if (this.history.loaded) await this.history.refresh(); else await this.history.load();
      this.historyError = "";
    } catch (e) {
      this.historyError = e instanceof C.LibraryError ? e.message : "活动修正文件读取失败，已停止活动编辑，请检查访问权限";
    }
    this.notifyHistory();
  }
  async editHistory(row, change) {
    if (this.unloaded) throw new C.LibraryError("插件已重载，请重新打开活动记录后操作");
    if (this.historyError) throw new C.LibraryError(this.historyError);
    const account = this.historyAccount();
    const username = this.settings.username;
    if (!account || row.key !== `${account.uid}:${row.subjectId}:${row.id}`) throw new C.LibraryError("账号或活动已变化，请重新打开活动页后重试");
    const receipt = await this.history.change(account.uid, row.subjectId, row, change, row.revision);
    this.state.historyStorage = 1;
    this.state.historyIdentity = { username, uid: account.uid, offset: account.offset };
    try { if (!this.unloaded) await this.save(); }
    catch { this.notify("活动修改已保存，但启动保护设置保存失败，请检查插件配置权限", true); }
    this.notifyHistory(); return receipt;
  }
  notifyHistory() { for (const panel of this.panels) panel.refreshHistoryView?.(); }
  historyNotice(message, undo) {
    if (this.unloaded) return;
    const content = document.createElement("div"); content.append(document.createTextNode(message + " "));
    const action = document.createElement("button"); action.type = "button"; action.textContent = "撤销"; content.append(action);
    const notice = new Notice(content, 7000);
    this.register?.(() => notice.hide());
    action.addEventListener("click", async () => {
      action.disabled = true;
      try { await undo(); notice.hide(); this.notify("已撤销本地修改"); }
      catch (e) { action.disabled = false; this.notify(e instanceof C.LibraryError ? e.message : "撤销失败，可重新打开活动记录后恢复", true); }
    });
  }
  async entryFields(note) { await this.library.refresh(); return this.library.get(note.fm.bgm_id).fm; }
  async updateEntry(note, change) {
    const updated = await this.library.update(note.fm.bgm_id, change);
    // The caller keeps its original snapshot for concurrency checks until it explicitly rereads.
    return updated;
  }
  async coverSource(url, info) {
    if (!this.coverModule.coverUrl(url) || this.settings.coverCache === false) return url;
    const file = await this.covers.get(url, info);
    return file ? this.app.vault.adapter.getResourcePath(path.relative(this.app.vault.adapter.getBasePath(), file).replace(/\\/g, "/")) : null;
  }
  async save() {
    const data = JSON.parse(JSON.stringify(this.state));
    this.saves = this.saves.catch(() => {}).then(() => this.saveData(data));
    await this.saves;
  }
  configureTimer() {
    if (this.timer) window.clearInterval(this.timer);
    if (this.settings.autoPull) {
      const minutes = Math.max(5, Number(this.settings.intervalMinutes) || 30);
      this.timer = window.setInterval(() => {
        if (this.settings.username && !this.busy) this.run(() => this.syncAll(false), true);
        if (this.settings.username && !this.activityRunning) this.refreshActivity({ quiet: true });
        if ([...this.panels].some(panel => panel.screen === "broadcast")) this.refreshBroadcast();
      }, minutes * 60000);
      this.registerInterval(this.timer);
    }
  }
  async run(action, quiet = false) {
    if (this.busy) { if (!quiet) new Notice("媒体库正在处理上一项操作"); return; }
    this.busy = true;
    this.updatePanelBusy();
    try { return await action(); }
    catch (e) {
      this.logger.record("operation.failed", { operation: "run", code: e.diagnosticCode || "OPERATION_FAILED" });
      const message = e instanceof C.LibraryError ? e.message : "操作未完成，请检查网络连接或文件访问权限后重试。";
      this.status.setText("AnimeStream · 操作未完成");
      new Notice(message, 12000);
    } finally { this.busy = false; this.updatePanelBusy(); }
  }
  updatePanelBusy() { for (const panel of this.panels) panel.updateBusy(); }
  notify(message, error = false) { if (!this.unloaded && message) return new Notice(message, error ? 8000 : 3500); }
  async testBangumiConnection() {
    const started = Date.now();
    this.logger.record("diagnostic.start", { operation: "identity" });
    await this.client().verifyIdentity();
    this.logger.record("diagnostic.completed", { operation: "identity", durationMs: Date.now() - started });
    new Notice(`Bangumi 连接成功，用时 ${Date.now() - started} 毫秒`);
  }
  async openDebugFolder() {
    await this.logger.ensureFolder();
    const error = await require("electron").shell.openPath(this.logger.folder);
    if (error) throw new C.LibraryError("无法打开日志目录，请检查文件访问权限");
  }
  notifyPanels(id, detail) {
    for (const panel of this.panels) panel.refresh(id, detail).catch(() => {});
  }
  notifyBroadcast() {
    for (const panel of this.panels) panel.renderBroadcast();
    for (const view of this.broadcastSettingsViews || []) {
      if (view.el.isConnected) view.update();
      else this.broadcastSettingsViews.delete(view);
    }
  }
  async refreshBroadcast(options = {}) {
    if (this.unloaded) return;
    if (this.broadcastRefreshTask) return this.broadcastRefreshTask;
    this.broadcastRefreshing = true;
    this.notifyBroadcast();
    this.broadcastRefreshTask = (async () => {
      let tracked = false;
      try {
        const entries = await this.notes();
        if (this.unloaded) return;
        tracked = this.broadcastModule.watching(entries).length > 0;
        for (const panel of this.panels) if (panel.screen === "broadcast") panel.entries = entries;
        await this.broadcast.refresh(entries, options);
        if (!this.unloaded && options.force) {
          if (!tracked) this.notify("当前没有在看的动画");
          else if (this.broadcast.error) this.notify(`${this.broadcast.error}${this.broadcast.data.updatedAt ? "，继续显示已有缓存" : ""}`, true);
        }
      } catch {
        this.broadcast.error = "无法读取本地收藏，请检查媒体库数据后重试";
        if (!this.unloaded && options.force) this.notify(this.broadcast.error, true);
      }
    })().finally(() => {
      this.broadcastRefreshing = false;
      this.broadcastRefreshTask = null;
      if (!this.unloaded) this.notifyBroadcast();
    });
    return this.broadcastRefreshTask;
  }
  activityAccount() {
    const id = Object.hasOwn(this.activityCache.bindings, this.settings.username) ? this.activityCache.bindings[this.settings.username] : null;
    return id ? this.activityCache.accounts[id] : null;
  }
  notifyActivity() {
    for (const panel of this.panels) panel.heatmap?.render();
    this.notifyHistory();
    for (const view of this.activitySettingsViews || []) {
      if (view.el.isConnected) view.update();
      else this.activitySettingsViews.delete(view);
    }
  }
  async saveActivity() {
    const data = JSON.stringify(this.activityCache);
    this.activitySaves = this.activitySaves.catch(() => {}).then(async () => {
      const temporary = this.activityPath + ".tmp";
      await fs.writeFile(temporary, data, "utf8");
      await fs.rename(temporary, this.activityPath);
    });
    await this.activitySaves;
  }
  async refreshActivity({ full = false, quiet = false } = {}) {
    if (this.activityRunning || this.unloaded || !this.settings.username) return;
    if (quiet && (this.activityAccount()?.paused || this.activityCache.pausedUsers?.[this.settings.username] === true)) return;
    const username = this.settings.username;
    const run = { username, cancelled: false };
    this.activityRun = run;
    this.activityRunning = true;
    this.activityError = "";
    this.notifyActivity();
    try {
      if (this.activityCacheError) throw new C.LibraryError(this.activityCacheError);
      const identity = await this.client().verifyIdentity();
      if (this.unloaded || run.cancelled || this.settings.username !== username) return;
      const key = String(identity.id);
      const account = this.activityCache.accounts[key] ||= this.timeline.newAccount(identity);
      account.username = identity.username;
      account.offset = this.timeline.offsetHours(identity.time_offset);
      account.paused = false;
      if (this.activityCache.pausedUsers) delete this.activityCache.pausedUsers[username];
      const backfillDetails = account.detailsVersion !== this.timeline.DETAILS_VERSION;
      if (full || backfillDetails && account.job?.detailsVersion !== this.timeline.DETAILS_VERSION) account.job = null;
      Object.defineProperty(this.activityCache.bindings, username, { value: key, enumerable: true, writable: true, configurable: true });
      const web = new this.timeline.WebTimelineClient(identity.username, identity.id, this.bangumiTransport,
        html => new DOMParser().parseFromString(html, "text/html"), account.offset);
      const client = new this.timeline.TimelineClient(identity.username, identity.id, this.bangumiTransport, { web });
      const options = {
        full: full || backfillDetails, details: true, cancelled: () => this.unloaded || run.cancelled || this.settings.username !== username,
        persist: async () => { await this.saveActivity(); this.notifyActivity(); }
      };
      let result = await this.timeline.syncTimeline(account, client, options);
      if (result.complete && result.full && !options.cancelled()) {
        result = await this.timeline.syncTimeline(account, client, { ...options, full: false });
      }
      if (result.paused && !options.cancelled()) {
        account.paused = true;
        await this.saveActivity();
      }
      if (!quiet && !options.cancelled() && !result.complete) this.notify("已保存补拉进度，可在设置中继续");
    } catch (e) {
      this.logger.record("operation.failed", { operation: "activity", code: e.diagnosticCode || "ACTIVITY_FAILED" });
      this.activityError = e instanceof C.LibraryError ? e.message : "活动同步未完成，已保留历史检查点，请稍后继续";
      if (!quiet) this.notify(this.activityError, true);
    } finally {
      this.activityRunning = false;
      this.activityRun = null;
      if (!this.unloaded) this.notifyActivity();
    }
  }
  async pauseActivity() {
    if (this.activityRun) this.activityRun.cancelled = true;
    if (this.activityCacheError) { this.notify(this.activityCacheError, true); this.notifyActivity(); return; }
    const username = this.activityRun?.username || this.settings.username;
    if (!username) return;
    this.activityCache.pausedUsers ||= {};
    Object.defineProperty(this.activityCache.pausedUsers, username, { value: true, enumerable: true, writable: true, configurable: true });
    const account = this.activityCache.accounts[this.activityCache.bindings[username]];
    if (account) account.paused = true;
    try { await this.saveActivity(); this.notify("已暂停时光机自动刷新，检查点已保留"); }
    catch { this.activityError = "暂停状态保存失败，请稍后重试"; this.notify(this.activityError, true); }
    this.notifyActivity();
  }
  requestActivityRefresh() {
    if (typeof window.setTimeout !== "function") return;
    if (this.activityRefreshTimer) window.clearTimeout(this.activityRefreshTimer);
    this.activityRefreshTimer = window.setTimeout(() => this.refreshActivity({ quiet: true }), 3000);
  }
  async openHistoryLink(params) {
    if (this.unloaded) throw new C.LibraryError("插件已重载，请重新点击清单中的链接");
    let target;
    try { target = this.historyLinks.parse(params); } catch (e) { throw new C.LibraryError(e.message); }
    if (target.vault !== this.app.vault.getName()) throw new C.LibraryError("核对链接不属于当前 Obsidian 库");
    if (this.historyAccount()?.uid !== target.uid) throw new C.LibraryError("核对链接属于另一个 Bangumi 账号，请先检查插件账号与活动缓存");
    const generation = this.historyLinkSequence = (this.historyLinkSequence || 0) + 1;
    await this.refreshHistory();
    if (this.historyError) throw new C.LibraryError(this.historyError);
    const entries = await this.notes(), account = this.historyAccount();
    if (generation !== this.historyLinkSequence || this.unloaded) return;
    if (account?.uid !== target.uid) throw new C.LibraryError("账号已变化，请重新点击核对链接");
    const rows = this.completionHistory.activityRows(account, this.history.read(), target.subjectId);
    const row = target.eventId == null ? rows[0] : rows.find(r => r.id === target.eventId);
    if (!row && target.eventId != null) throw new C.LibraryError("这条活动尚未同步或不属于该作品，请在插件设置刷新活动后重试");
    const fm = entries.find(n => n.fm.bgm_id === target.subjectId)?.fm;
    if (!row && !fm) throw new C.LibraryError("本地未找到这个条目，请先同步活动");
    const record = { title: fm?.title || row?.subject.title || `条目 ${target.subjectId}`, cover: fm?.cover || "", mediaType: fm?.subject_type || row?.subject.type || 2 };
    const leaf = await this.openHome();
    if (generation !== this.historyLinkSequence || this.unloaded) return;
    await leaf.view.showHistoryTarget(target.subjectId, row?.id || null, record, { deleted: !!row?.deleted });
  }
  async openHome(subjectId) {
    if (!this.openingHome) this.openingHome = (async () => {
      const leaves = this.app.workspace.getLeavesOfType("media-library-view");
      let leaf = leaves[0];
      if (!leaf) { leaf = this.app.workspace.getLeaf("tab"); await leaf.setViewState({ type: "media-library-view", active: true }); }
      for (const duplicate of leaves.slice(1)) duplicate.detach();
      return leaf;
    })().finally(() => { this.openingHome = null; });
    const leaf = await this.openingHome;
    await this.app.workspace.revealLeaf(leaf);
    if (subjectId) await leaf.view.showSubject(subjectId);
    return leaf;
  }
  async openDownloadManager() {
    this.app.setting.close();
    const leaf = await this.openHome(); await leaf.view.ready;
    leaf.view.panel?.showDownloads();
  }
  async openDownloadFolder(folder = this.downloads.root) {
    return this.downloadFolders.openFolder(folder);
  }
  openDownloadSettings() {
    this.app.setting.open();this.app.setting.openTabById(this.manifest.id);
  }
  async openGuide() {
    const guide = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "docs", "user", "使用指南.md");
    let text;
    try { text = await fs.readFile(guide, "utf8"); }
    catch { this.notify("找不到使用指南文件，请重新安装插件", true); return; }
    this.app.setting.close();
    new GuideModal(this.app, text).open();
  }
  async fm(file) {
    const content = await this.app.vault.read(file);
    const info = getFrontMatterInfo(content);
    return info.exists ? parseYaml(info.frontmatter) || {} : {};
  }
  async legacyEntries() {
    const notes = [];
    const root = this.app.vault.adapter.getBasePath();
    for (const meta of Object.values(C.MEDIA_TYPES)) {
      const folder = path.join(root, meta.folder);
      let files;
      try {
        const stat = await fs.lstat(folder);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new C.LibraryError("旧媒体目录含链接，已停止迁移");
        files = await fs.readdir(folder, { withFileTypes: true });
      } catch (e) { if (e.code === "ENOENT") continue; throw e; }
      for (const file of files) {
        if (!file.name.endsWith(".md")) continue;
        if (!file.isFile() || file.isSymbolicLink()) throw new C.LibraryError("旧条目含链接，已停止迁移");
        const raw = await fs.readFile(path.join(folder, file.name), "utf8"), info = getFrontMatterInfo(raw);
        const fm = info.exists ? parseYaml(info.frontmatter) || {} : {};
        if (Number.isSafeInteger(fm.bgm_id)) notes.push({ path: `${meta.folder}/${file.name}`, fm, raw, body: raw.slice(info.contentStart) });
      }
    }
    const ids = new Set();
    for (const note of notes) {
      if (ids.has(note.fm.bgm_id)) throw new C.LibraryError("媒体库中有重复 bgm_id，已停止同步");
      ids.add(note.fm.bgm_id);
    }
    return notes;
  }
  async notes() { await this.library.refresh(); return this.library.list(); }
  async currentNote() {
    const selected = this.app.workspace.activeLeaf?.view?.panel?.selectedId || this.currentSubjectId;
    const note = (await this.notes()).find(n => n.fm.bgm_id === selected);
    if (!note) throw new C.LibraryError("请先从媒体库看板打开一个条目");
    if (note.fm.bgm_user !== this.settings.username) throw new C.LibraryError("条目绑定账号与当前设置不一致");
    return note;
  }
  async subjectNote(id) {
    const note = (await this.notes()).find(note => note.fm.bgm_id === id);
    if (!note) throw new C.LibraryError("未找到收藏条目，请先刷新媒体库");
    if (note.fm.bgm_user !== this.settings.username) throw new C.LibraryError("条目绑定账号与当前设置不一致");
    return note;
  }
  // 身份核对、收藏和章节同时请求；身份确认后才使用读到的数据。缓存类型不是分集作品时，章节等收藏返回后再决定是否读取。
  async loadSubjectDetail(id) {
    const started = Date.now(), note = await this.subjectNote(id), client = this.client();
    const early = C.mediaInfo(note.fm).progress === "episodes" ? client.episodes(id) : null;
    early?.catch(() => {});
    const [, collection] = await Promise.all([client.verifyIdentity(), client.collection(id)]);
    const wanted = C.mediaInfo(collection).progress === "episodes";
    const episodes = wanted ? await (early || client.episodes(id)) : undefined;
    if (client.username !== this.settings.username) throw new C.LibraryError("账号设置已变化，请重新打开条目");
    this.logger.record("detail.loaded", { operation: "subject_detail", subjectId: id, durationMs: Date.now() - started, requests: 2 + (wanted || early ? 1 : 0) });
    await this.storePersonalCollections([collection], client.username);
    if (episodes && collection.type === 3) {
      const airdates = this.collectionData.episodeAirdates(episodes);
      if (!same(note.fm.episode_airdates, airdates)) await this.updateEntry(note, fm => { fm.episode_airdates = airdates; });
    }
    note.fm = await this.entryFields(note);
    const snapshot = C.snapshot(collection, episodes);
    let pendingState = note.fm.sync_state;
    try {
      const remaining = C.planSync(note.fm, this.state.baselines[this.key(id)], snapshot);
      if (remaining.conflicts.length) pendingState = "冲突";
      else if (C.hasWrites(remaining)) pendingState = "待回写";
    } catch { pendingState = "待回写"; }
    return { note, collection, episodes, snapshot, pendingState };
  }
  // 公开条目资料：先返回缓存，过期或没有缓存时再请求；失败不影响收藏与章节。
  async subjectInfoCached(id) {
    await this.subjectInfo.load().catch(() => {});
    return this.subjectInfo.cached(id);
  }
  // 下载目录用的 Bangumi 中文名：收藏里有明确中文名时直接用，否则读公开资料；中文名为空时返回空串，不回退原名。
  async bangumiChineseName(id) {
    const fm = this.library?.list().find(note => note.fm.bgm_id === id)?.fm;
    if (fm?.title && fm.original_title && fm.title !== fm.original_title) return fm.title;
    const cached = await this.subjectInfoCached(id);
    if (typeof cached?.name_cn === "string") return cached.name_cn;
    return (await this.loadSubjectInfo(id)).name_cn || "";
  }
  async loadSubjectInfo(id) {
    const started = Date.now(), item = await this.subjectInfo.fetch(id, this.client());
    this.logger.record("detail.loaded", { operation: "subject_info", subjectId: id, durationMs: Date.now() - started, requests: 1 });
    return item;
  }
  async applyBangumiAction(id, action, expected) {
    if (this.busy) throw new C.LibraryError("正在同步，请稍后再操作");
    this.busy = true;
    this.updatePanelBusy();
    let wrote = false, attempted = false;
    try {
      const note = await this.subjectNote(id), expectedLocal = localFields(note.fm);
      const baselineKey = this.key(id), base = this.state.baselines[baselineKey];
      if (!base) throw new C.LibraryError("缺少同步记录，请先完成一次同步");
      const client = await this.clientForWrite();
      let collection = await client.collection(id);
      const hasEpisodes = C.mediaInfo(collection).progress === "episodes";
      let episodes = hasEpisodes ? await client.episodes(id) : undefined;
      const remote = C.snapshot(collection, episodes);
      C.planSync(note.fm, base, remote);
      const plan = C.planImmediateAction(remote, action, expected, episodes);
      if (this.unloaded || client.username !== this.settings.username) throw new C.LibraryError("插件或账号设置已变化，请重新操作");
      if (!same(localFields(await this.entryFields(note)), expectedLocal)) throw new C.LibraryError("收藏数据已变化，请刷新后再操作");
      if (C.hasWrites(plan)) {
        attempted = true;
        await client.write(id, plan);
        wrote = true;
      } else if (action.kind === "episode" && action.value === 0) {
        // A previous V0 removal may have succeeded before the web update failed.
        await client.cancelWebEpisode(action.id);
        wrote = true;
      }
      if (wrote) {
        collection = await client.collection(id);
        episodes = hasEpisodes ? await client.episodes(id) : undefined;
      }
      const confirmed = C.snapshot(collection, episodes);
      if (!C.actionMatches(confirmed, action, plan.episodeIds)) {
        throw new C.LibraryError("未能确认 Bangumi 的最新进度，请刷新后核对");
      }
      if (this.unloaded || client.username !== this.settings.username) throw new C.LibraryError("插件或账号设置已变化，请刷新后核对");
      const rebased = C.rebaseImmediateAction(note.fm, base, confirmed, action, plan.episodeIds);
      await this.commitNote(note, collection, episodes, rebased.merged, rebased.state, expectedLocal);
      this.state.baselines[baselineKey] = rebased.baseline;
      await this.save();
      const detail = { note, collection, episodes, snapshot: confirmed, pendingState: rebased.state };
      this.notifyPanels(id, detail);
      this.requestActivityRefresh();
      return detail;
    } catch (e) {
      this.logger.record("operation.failed", { operation: "immediate_action", subjectId: id, episodeId: action.id, code: e.diagnosticCode || "ACTION_FAILED" });
      if (wrote) throw new C.LibraryError("Bangumi 已接收修改，但本地核对未完成。请刷新当前条目确认结果，勿连续重复点击。");
      if (attempted && action.kind === "episode_until") throw new C.LibraryError("批量章节修改未能完成，请刷新当前条目核对结果后重试。");
      throw e;
    } finally {
      this.playback?.invalidate(id);
      this.busy = false;
      this.updatePanelBusy();
    }
  }
  requireAnime(note) {
    if (C.mediaInfo(note.fm).id !== 2) throw new C.LibraryError("RSS 自动下载目前仅用于动画");
  }
  async editRss(id) {
    const note = await this.subjectNote(id);
    this.requireAnime(note);
    new RssModal(this, note).open();
  }
  key(id) { return `${this.settings.username}:${id}`; }
  secret(key, label) {
    const name = this.settings[key];
    if (!name) return "";
    if (!this.app.secretStorage?.getSecret) throw new C.LibraryError("钥匙串需要 Obsidian 1.11.4 或更新版本");
    let value;
    try { value = this.app.secretStorage.getSecret(name); }
    catch { throw new C.LibraryError(`${label}密钥读取失败，请检查 Obsidian 钥匙串`); }
    if (typeof value !== "string" || !value.trim()) {
      throw new C.LibraryError(`${label}密钥“${name}”不存在或为空，请在 Obsidian 钥匙串中配置`);
    }
    return value;
  }
  client() { return new C.BangumiClient(this.settings.username, this.secret("bangumiSecret", "Bangumi").trim(), this.bangumiTransport); }
  qbitClient() {
    const mode = this.settings.qbitAuthMode || "password";
    return new C.QbitClient(this.settings.qbitUrl, this.settings.qbitUsername, mode === "password" ? this.secret("qbitSecret", "qBittorrent") : "", undefined, {
      authMode: mode, apiKey: mode === "api-key" ? this.secret("qbitApiKeySecret", "qBittorrent API") : "",
      timeout: (Number(this.settings.qbitTimeoutSeconds) || 10) * 1000,
      log: (event, fields) => this.logger?.record(event, fields)
    });
  }
  async testQbitConnection() {
    if (this.qbitConnecting) return;
    const settings = this.qbitSettingsIdentity(); this.qbitConnecting = true; this.qbitConnectionError = ""; this.notifyQbitSettings();
    try {
      const client = this.qbitClient(), info = await client.connectionInfo();
      if (this.unloaded || settings !== this.qbitSettingsIdentity()) throw new C.LibraryError("连接配置已变化，请重新测试");
      this.state.qbitCheck = { ...info, endpoint: client.base, authMode: client.authMode, settings, checkedAt: new Date().toISOString() };
      await this.save(); this.notify(`qBittorrent 已连接：${info.version}，${info.torrentCount} 个任务`);
      return this.state.qbitCheck;
    } catch (error) {
      this.qbitConnectionError = error instanceof C.LibraryError ? error.message : "qBittorrent 连接测试失败，请检查设置后重试";
      throw new C.LibraryError(this.qbitConnectionError);
    } finally { this.qbitConnecting = false; this.notifyQbitSettings(); }
  }
  qbitSettingsIdentity() { return JSON.stringify([this.settings.qbitUrl, this.settings.qbitAuthMode || "password", this.settings.qbitUsername, this.settings.qbitSecret, this.settings.qbitApiKeySecret]); }
  notifyQbitSettings() {
    for (const view of this.qbitSettingsViews || []) { if (!view.el.isConnected) this.qbitSettingsViews.delete(view); else view.update(); }
  }
  async clientForWrite() {
    const client = this.client();
    await client.verifyIdentity();
    return client;
  }
  async ensureFolder(folder) {
    if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
  }
  async createNote(collection) {
    return this.library.add({ bgm_id: collection.subject_id, ...this.collectionData.personalFields(collection) });
  }
  async storePersonalCollections(collections, username) {
    if (username !== this.settings.username || this.unloaded) throw new C.LibraryError("账号设置已变化，已停止更新个人资料");
    const updates = new Map();
    for (const c of collections) {
      if (!Number.isSafeInteger(c.subject_id) || c.subject_id <= 0 || updates.has(c.subject_id)) throw new C.LibraryError("收藏资料含重复或无效 ID，已保留本地数据");
      updates.set(c.subject_id, this.collectionData.personalFields(c));
    }
    if (![...updates.values()].some(fields => Object.keys(fields).length)) return 0;
    let changed = 0;
    await this.library.mutate(data => {
      if (username !== this.settings.username || this.unloaded) throw new C.LibraryError("账号设置已变化，已停止更新个人资料");
      for (const { fm } of data.entries) {
        const fields = updates.get(fm.bgm_id);
        if (!fields || !Object.keys(fields).length) continue;
        if (fm.bgm_user && fm.bgm_user !== username) throw new C.LibraryError("收藏条目绑定另一个账号，已停止更新个人资料");
        if (Object.entries(fields).some(([key, value]) => !same(fm[key], value))) { Object.assign(fm, fields); changed++; }
      }
    });
    return changed;
  }
  async commitNote(note, collection, episodes, result, state, expected) {
    const subject = collection.subject || {};
    const meta = C.mediaInfo(collection);
    const title = subject.name_cn || subject.name || note.fm.title || `Bangumi ${collection.subject_id}`;
    await this.updateEntry(note, fm => {
      if (expected && !same(localFields(fm), expected)) throw new C.LibraryError("收藏数据在同步期间发生修改，已停止覆盖；请重试");
      const before = JSON.stringify(fm);
      Object.assign(fm, {
        media_type: meta.key, subject_type: meta.id, bgm_id: collection.subject_id, bgm_user: this.settings.username,
        title, original_title: subject.name || "", bgm_url: `https://bgm.tv/subject/${collection.subject_id}`,
        status: result.status, score: result.score,
        episodes_total: subject.eps ?? note.fm.episodes_total ?? 0,
        cover: subject.images?.large || subject.images?.common || "",
        air_date: subject.date || "", sync_state: state
      });
      Object.assign(fm, this.collectionData.personalFields(collection));
      if (meta.progress === "book") {
        fm.chapters_read = result.chapters_read;
        fm.volumes_read = result.volumes_read;
        fm.volumes_total = subject.volumes ?? note.fm.volumes_total ?? 0;
      } else if (meta.progress === "episodes") fm.watched_episodes = collection.ep_status;
      if (result.episodes) fm.watched_episode_ids = C.watchedIds(result.episodes);
      if (meta.progress !== "episodes" || collection.type !== 3) delete fm.episode_airdates;
      else if (episodes) fm.episode_airdates = this.collectionData.episodeAirdates(episodes);
      if (meta.id === 2) {
        if (fm.rss_enabled === undefined) fm.rss_enabled = false;
        if (!fm.rss_feeds) fm.rss_feeds = [];
        if (fm.rss_include === undefined) fm.rss_include = "";
        if (fm.rss_exclude === undefined) fm.rss_exclude = "";
        if (fm.rss_regex === undefined) fm.rss_regex = false;
        if (!fm.download_folder) fm.download_folder = `${C.safeName(title)} (${collection.subject_id})`;
      }
      if (!fm.tags) fm.tags = [`media/${meta.key}`];
      if (JSON.stringify(fm) !== before) fm.synced_at = new Date().toISOString();
    });
    note.fm = await this.entryFields(note);
  }
  async syncOne(client, note, collection, allowPush, forceEpisodes = false) {
    if (client.username !== this.settings.username) throw new C.LibraryError("同步期间账号设置发生变化，请重新同步");
    if (note.fm.bgm_user && note.fm.bgm_user !== this.settings.username) {
      throw new C.LibraryError("库中已有条目绑定另一个 Bangumi 账号；请使用独立库");
    }
    const key = this.key(collection.subject_id), base = this.state.baselines[key];
    const needEpisodes = client.token && C.mediaInfo(collection).progress === "episodes" && (forceEpisodes || collection.type === 3 || base?.episodes);
    const episodes = needEpisodes ? await client.episodes(collection.subject_id) : undefined;
    const remote = C.snapshot(collection, episodes);
    const expected = localFields(note.fm);
    if (base?.episodes && !remote.episodes && !same(note.fm.watched_episode_ids, C.watchedIds(base.episodes))) {
      await this.updateEntry(note, fm => { fm.sync_state = "待授权"; });
      return "pending";
    }
    const plan = C.planSync(note.fm, base, remote);
    if (plan.conflicts.length) {
      await this.updateEntry(note, fm => { fm.sync_state = "冲突"; });
      return "conflict";
    }
    if (C.hasWrites(plan) && !allowPush) {
      await this.updateEntry(note, fm => { fm.sync_state = "待回写"; });
      return "pending";
    }
    let finalCollection = collection, finalEpisodes = episodes, finalSnapshot = remote;
    if (C.hasWrites(plan)) {
      if (client.username !== this.settings.username) throw new C.LibraryError("同步期间账号设置发生变化，请重新同步");
      if (!same(localFields(await this.entryFields(note)), expected)) throw new C.LibraryError("本地进度已变化，请重新同步");
      // 写入前再次读取，缩小远端修改与本次同步之间的竞争窗口。
      const freshCollection = await client.collection(collection.subject_id);
      const freshEpisodes = needEpisodes ? await client.episodes(collection.subject_id) : undefined;
      const freshPlan = C.planSync(note.fm, base, C.snapshot(freshCollection, freshEpisodes));
      if (freshPlan.conflicts.length) {
        await this.updateEntry(note, fm => { fm.sync_state = "冲突"; });
        return "conflict";
      }
      await client.write(collection.subject_id, freshPlan);
      finalCollection = await client.collection(collection.subject_id);
      finalEpisodes = needEpisodes ? await client.episodes(collection.subject_id) : undefined;
      finalSnapshot = C.snapshot(finalCollection, finalEpisodes);
      if (C.syncFields(finalSnapshot).some(field => finalSnapshot[field] !== freshPlan.merged[field]) ||
          freshPlan.episodeChanges.some(e => finalSnapshot.episodes?.[e.id] !== e.type)) {
        throw new C.LibraryError("Bangumi 写入后核对未通过；本地修改已保留，请重试");
      }
    }
    // 无 Token 的只读刷新不丢弃此前保存的剧集基线。
    if (!finalSnapshot.episodes && base?.episodes) finalSnapshot.episodes = base.episodes;
    if (client.username !== this.settings.username) throw new C.LibraryError("同步期间账号设置发生变化，请重新同步");
    await this.commitNote(note, finalCollection, finalEpisodes, finalSnapshot, "已同步", expected);
    this.state.baselines[key] = finalSnapshot;
    await this.save();
    this.notifyPanels(collection.subject_id, { note, collection: finalCollection, episodes: finalEpisodes, snapshot: finalSnapshot });
    if (C.hasWrites(plan)) this.requestActivityRefresh();
    return "synced";
  }
  async syncAll(allowPush) {
    const client = allowPush ? await this.clientForWrite() : this.client();
    if (!allowPush && client.token) await client.verifyIdentity();
    this.status.setText("AnimeStream · 同步中");
    const collections = await client.collections();
    await this.storePersonalCollections(collections, client.username);
    const notes = await this.notes(), byId = new Map(notes.map(n => [n.fm.bgm_id, n]));
    const counts = { synced: 0, pending: 0, conflict: 0, failed: 0 };
    let firstError = "";
    for (const collection of collections) {
      let note;
      try {
        note = byId.get(collection.subject_id) || await this.createNote(collection);
        counts[await this.syncOne(client, note, collection, allowPush)]++;
      } catch (e) {
        this.logger.record("operation.failed", { operation: "sync_item", subjectId: collection.subject_id, code: e.diagnosticCode || "SYNC_ITEM_FAILED" });
        counts.failed++;
        if (note) await this.updateEntry(note, fm => { fm.sync_state = "同步失败"; });
        firstError ||= `条目 ${collection.subject_id}：${e instanceof C.LibraryError ? e.message : "同步失败，本地内容已保留"}`;
      }
    }
    this.status.setText(`AnimeStream · 已同步 ${counts.synced} · 待处理 ${counts.pending + counts.conflict + counts.failed}`);
    this.notifyPanels();
    if (allowPush) this.requestActivityRefresh();
    const issues = [counts.pending && `待回写 ${counts.pending}`, counts.conflict && `冲突 ${counts.conflict}`, counts.failed && `失败 ${counts.failed}`].filter(Boolean);
    if (issues.length) new Notice(`Bangumi 同步：${issues.join("，")}${firstError ? `\n${firstError}` : ""}`, 10000);
  }
  async resolveConflict(id) {
    const note = id ? await this.subjectNote(id) : await this.currentNote(), client = await this.clientForWrite();
    const collection = await client.collection(note.fm.bgm_id);
    const hasEpisodes = C.mediaInfo(collection).progress === "episodes";
    const episodes = hasEpisodes ? await client.episodes(note.fm.bgm_id) : undefined;
    const remote = C.snapshot(collection, episodes);
    const plan = C.planSync(note.fm, this.state.baselines[this.key(note.fm.bgm_id)], remote);
    if (!plan.conflicts.length) throw new C.LibraryError("当前没有冲突，可执行双向同步");
    new ChoiceModal(this.app, "解决同步冲突",
      plan.conflicts.map(c => `${c.field}：本地 ${c.local} / Bangumi ${c.remote}`).join("\n"),
      [
        ["采用 Bangumi", () => this.run(async () => {
          const fresh = await client.collection(note.fm.bgm_id), eps = hasEpisodes ? await client.episodes(note.fm.bgm_id) : undefined;
          const snap = C.snapshot(fresh, eps);
          await this.commitNote(note, fresh, eps, snap, "已同步", localFields(note.fm));
          this.state.baselines[this.key(note.fm.bgm_id)] = snap; await this.save();
          this.notifyPanels(note.fm.bgm_id, { note, collection: fresh, episodes: eps, snapshot: snap });
        })],
        ["保留本地并回写", () => this.run(async () => {
          const fresh = await client.collection(note.fm.bgm_id), eps = hasEpisodes ? await client.episodes(note.fm.bgm_id) : undefined;
          if (!same(C.snapshot(fresh, eps), remote)) throw new C.LibraryError("远端又有变化，请重新查看冲突");
          this.state.baselines[this.key(note.fm.bgm_id)] = remote;
          await this.save();
          await this.syncOne(client, note, fresh, true, true);
        })]
      ]).open();
  }
  async previewRss() {
    const notes = (await this.notes()).filter(note => C.mediaInfo(note.fm).id === 2);
    if (!notes.length) throw new C.LibraryError("请先同步 Bangumi 动画");
    const client = this.qbitClient();
    await client.login();
    const plan = await client.preview(notes.map(n => n.fm), this.settings.downloadRoot, this.settings.rulePrefix);
    if (!plan.rows.length) throw new C.LibraryError("尚未启用任何动画的 RSS 订阅，请先在条目面板中配置");
    new RssPreviewModal(this, client, plan).open();
  }
}

class GuideModal extends Modal {
  constructor(app, text) {
    super(app);
    const heading = /^# (.+)\r?\n/.exec(text);
    this.title = heading ? heading[1].trim() : "AnimeStream 使用指南";
    this.text = heading ? text.slice(heading[0].length) : text;
  }
  onOpen() {
    this.titleEl.setText(this.title);
    void MarkdownRenderer.render(this.app, this.text, this.contentEl, "", this).catch(() => {
      this.contentEl.createEl("p", { text: "指南无法显示，请重试。" });
    });
  }
  onClose() { this.contentEl.empty(); }
}

class ChoiceModal extends Modal {
  constructor(app, title, message, choices) { super(app); Object.assign(this, { title, message, choices }); }
  onOpen() {
    this.contentEl.createEl("h2", { text: this.title });
    this.contentEl.createEl("pre", { text: this.message, cls: "media-library-summary" });
    for (const [label, action] of this.choices) {
      new Setting(this.contentEl).addButton(b => b.setButtonText(label).onClick(() => { this.close(); action(); }));
    }
  }
  onClose() { this.contentEl.empty(); }
}

class RssModal extends Modal {
  constructor(plugin, note) {
    super(plugin.app); Object.assign(this, { plugin, note });
    this.values = {
      rss_enabled: note.fm.rss_enabled === true, rss_feeds: note.fm.rss_feeds || [],
      rss_include: note.fm.rss_include || "", rss_exclude: note.fm.rss_exclude || "",
      rss_regex: note.fm.rss_regex === true, download_folder: note.fm.download_folder || ""
    };
  }
  onOpen() {
    this.contentEl.createEl("h2", { text: `${this.note.fm.title} · 下载订阅` });
    this.contentEl.createEl("p", { text: "为这部动画选择公共 RSS，并用番名、字幕组和清晰度筛选资源。保存后回首页点击“下载订阅”，预览并应用后才会生效。" });
    new Setting(this.contentEl).setName("启用自动下载").addToggle(t => t.setValue(this.values.rss_enabled).onChange(v => { this.values.rss_enabled = v; }));
    new Setting(this.contentEl).setName("RSS 地址（一行一个）").setDesc("这里填写公共订阅地址。带私人 Token 的个人 RSS 暂不在此配置。").addTextArea(t => t
      .setValue(this.values.rss_feeds.join("\n")).onChange(v => { this.values.rss_feeds = v.split("\n").map(s => s.trim()).filter(Boolean); }));
    for (const [key, label] of [
      ["rss_include", "包含关键词（如 *字幕组*番名*1080p*）"],
      ["rss_exclude", "排除关键词"], ["download_folder", "动画子目录"]
    ]) {
      new Setting(this.contentEl).setName(label).addText(t => t.setValue(this.values[key]).onChange(v => { this.values[key] = v; }));
    }
    new Setting(this.contentEl).setName("使用正则表达式").addToggle(t => t.setValue(this.values.rss_regex).onChange(v => { this.values.rss_regex = v; }));
    new Setting(this.contentEl).addButton(b => b.setButtonText("保存订阅").setCta().onClick(() => this.plugin.run(async () => {
      if (this.values.rss_enabled) C.makeRule({ ...this.note.fm, ...this.values }, this.plugin.settings.downloadRoot);
      await this.plugin.updateEntry(this.note, fm => { Object.assign(fm, this.values); });
      this.note.fm = await this.plugin.entryFields(this.note);
      this.plugin.notifyPanels(this.note.fm.bgm_id, { note: this.note });
      this.close(); new Notice("订阅已保存，下一步：预览并应用 qBittorrent RSS 规则");
    })));
  }
  onClose() { this.contentEl.empty(); }
}

class RssPreviewModal extends Modal {
  constructor(plugin, client, plan) { super(plugin.app); Object.assign(this, { plugin, client, plan }); }
  onOpen() {
    this.contentEl.createEl("h2", { text: "确认下载订阅" });
    this.contentEl.createEl("p", { text: "应用后，qBittorrent 将匹配 RSS 中现有及后续条目，并开始下载到下列目录。关闭 Obsidian 后仍会执行。" });
    if (this.plan.enableRss) this.contentEl.createEl("p", {
      cls: "media-library-warning",
      text: `将开启 qBittorrent 全局 RSS 抓取和自动下载。其他来源还有 ${this.plan.otherEnabledRules} 条启用的规则，也可能随之开始下载。`
    });
    for (const row of this.plan.rows) {
      this.contentEl.createEl("h3", { text: `${row.title} · ${row.rule.enabled ? "启用" : "停用"}` });
      if (row.rule.enabled) this.contentEl.createEl("pre", {
        cls: "media-library-summary",
        text: `包含：${row.rule.mustContain}\n排除：${row.rule.mustNotContain || "无"}\n保存到：${row.rule.savePath}\n订阅源：${row.rule.affectedFeeds.length} 个`
      });
    }
    this.contentEl.createEl("p", { text: "同种子的重复下载由 qBittorrent 处理；不同字幕组和版本需用关键词限制。应用部分失败时，可重新预览并重试。" });
    new Setting(this.contentEl).addButton(b => b.setButtonText("应用订阅").setCta().onClick(() => {
      this.close();
      this.plugin.run(async () => {
        const count = await this.client.apply(this.plan, this.plugin.settings.rulePrefix);
        new Notice(`已应用并核对 ${count} 条 RSS 规则`);
      });
    }));
  }
  onClose() { this.contentEl.empty(); }
}

class LibrarySettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl: el, plugin: p } = this;
    el.empty();
    el.addClass("media-library-settings", "ml-cel");
    el.createEl("h2", { text: "AnimeStream" });
    const status = el.createDiv({ cls: "ml-setup-status", attr: { role: "status", "aria-live": "polite" } });
    const group = title => { const g = el.createDiv({ cls: "ml-settings-group" }); g.createEl("h3", { text: title }); return g; };
    const changeSetting = async (key, value) => {
      p.settings[key] = value;
      await p.save();
      if (key === "username") p.notifyActivity();
      updateStatus();
    };
    const account = group("账号");
    let usernameInput;
    new Setting(account).setName("Bangumi 用户名或数字 ID").setDesc("个人主页地址 /user/ 后面的部分")
      .addText(t => { usernameInput = t.inputEl; t.setPlaceholder("例如 alice").setValue(p.settings.username).onChange(v => changeSetting("username", v.trim())); });
    new Setting(account).setName("Token").setDesc("在“设置 › 钥匙串”中添加，需要 write:collection 权限；不选时只读取公开收藏。")
      .addComponent(container => new SecretComponent(this.app, container)
        .setValue(p.settings.bangumiSecret)
        .onChange(name => changeSetting("bangumiSecret", name || "")));
    const sync = group("同步");
    new Setting(sync).setName("自动刷新收藏").setDesc("每隔几分钟（至少 5）读取一次 Bangumi 收藏，不会提交本地修改。")
      .addText(t => {
        t.inputEl.addClass("ml-settings-short"); t.inputEl.setAttribute("aria-label", "刷新间隔（分钟，至少 5）");
        t.setValue(String(p.settings.intervalMinutes)).onChange(async v => {
          if (!/^\d+$/.test(v) || Number(v) < 5 || Number(v) > 1440) return;
          p.settings.intervalMinutes = Number(v); await p.save(); p.configureTimer();
        });
      })
      .addToggle(t => t.setValue(p.settings.autoPull).onChange(async v => { p.settings.autoPull = v; await p.save(); p.configureTimer(); }));
    p.settingsActions.renderSync(sync, p, { Setting });
    const downloads = group("下载");
    p.renderQbitSettings(downloads);
    const data = group("资料与缓存");
    p.settingsActions.renderData(data, p, { Setting });
    p.renderCoverSettings(data);
    const help = group("帮助");
    p.settingsActions.renderGuide(help, p, { Setting });
    const diagnostics = help.createEl("details", { cls: "ml-settings-fold" });
    diagnostics.createEl("summary", { text: "诊断：测试 Bangumi 连接、请求超时、调试日志" });
    p.renderDebugSettings(diagnostics);

    // 顶部状态卡：首次使用时兼作配置向导，配置完成后显示连接状态。
    const jump = target => { target?.scrollIntoView({ block: "center" }); (target?.matches?.("input") ? target : target?.querySelector?.("input, button, select"))?.focus({ preventScroll: true }); };
    const card = (state, name, tag, desc, action) => {
      const item = status.createDiv({ cls: `ml-setup-card is-${state}` });
      const head = item.createDiv({ cls: "ml-setup-name" });
      head.createSpan({ cls: "ml-setup-dot", attr: { "aria-hidden": "true" } });
      head.createSpan({ text: name });
      if (tag) head.createSpan({ text: tag, cls: "ml-setup-tag" });
      item.createDiv({ text: desc, cls: "ml-setup-desc" });
      if (action) {
        const b = item.createEl("button", { text: action.label, cls: action.primary ? "mod-cta" : "" });
        b.addEventListener("click", action.run);
      }
    };
    const updateStatus = () => {
      if (!status.isConnected && status.parentElement !== el) return;
      status.empty();
      const user = p.settings.username;
      if (!user) card("todo", "Bangumi 账号", "必填", "填写用户名，并从钥匙串选择 Token，用来读取和同步收藏。", { label: "填写账号", primary: true, run: () => jump(usernameInput) });
      else if (!p.settings.bangumiSecret) card("warn", "Bangumi 账号", "只读", `${user}：没有选择 Token，只能读取公开收藏，不能提交进度。`, { label: "选择 Token", run: () => jump(account.querySelectorAll(".setting-item")[1]) });
      else card("ok", "Bangumi 账号", "", `${user}：已选择 Token。`);
      const check = p.state.qbitCheck, connected = check?.settings === p.qbitSettingsIdentity() && !p.qbitConnectionError;
      if (!p.settings.qbitUrl) card("idle", "qBittorrent", "可选", "用于自动下载新集。不配置也能正常追番和管理收藏。", { label: "配置", run: () => jump(downloads.querySelector(".setting-item")) });
      else if (connected) card("ok", "qBittorrent", "", `已连接 ${check.version}，${check.torrentCount} 个任务。`);
      else card("todo", "qBittorrent", "", p.qbitConnectionError || "已填写地址，还没有测试连接。", { label: p.qbitConnecting ? "测试中…" : "测试连接", run: () => p.run(() => p.testQbitConnection()) });
      const rss = [...downloads.querySelectorAll(".setting-item")].find(row => row.textContent.includes("个人 RSS"));
      if (p.settings.mikanRssSecret) card("ok", "蜜柑订阅", "", p.settings.autoDownloads === false ? "已选择个人 RSS；自动下载总开关已关闭。" : "已选择个人 RSS。");
      else if (!connected) card("idle", "蜜柑订阅", "可选", "连接 qBittorrent 后可以选择个人 RSS，自动下载新集。");
      else card("todo", "蜜柑订阅", "", "还没有选择个人 RSS，自动下载暂不生效。", { label: "选择 RSS", run: () => jump(rss) });
    };
    p.qbitSettingsViews ||= new Set();
    p.qbitSettingsViews.add({ el: status, update: updateStatus });
    updateStatus();
  }
}

module.exports = MediaLibrary;
