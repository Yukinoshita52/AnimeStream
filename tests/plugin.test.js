"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../core");

async function harness({ initialSaved = null, initialLibrary = null, initialHistory = null, secrets = new Map([["bangumi-ack", "fake-token"]]), subjectType = 2 } = {}) {
  class TFile { constructor(path) { this.path = path; } }
  const files = new Map(), contents = new Map(), notices = [], saved = [], ribbons = [], commands = [], processors = [];
  const protocols = new Map();
  const pluginDir = path.resolve(__dirname, "..");
  const frontmatter = text => {
    const match = text.match(/^---\n([\s\S]*?)\n---/);
    return { exists: !!match, frontmatter: match?.[1] || "" };
  };
  // 测试用 JSON frontmatter 是 YAML 的合法子集。
  const parse = text => text.startsWith("{") ? JSON.parse(text) : Object.fromEntries(text.trim().split("\n").map(line => {
    const [key, value] = line.split(":").map(s => s.trim());
    return [key, value === "true" ? true : /^\d+$/.test(value) ? Number(value) : value];
  }));
  const obsidian = {
    Plugin: class {
      async loadData() { return { ...initialSaved, settings: { debugLogging: false, ...initialSaved?.settings } }; }
      async saveData(data) { saved.push(JSON.parse(JSON.stringify(data))); }
      addStatusBarItem() { return { setText() {} }; }
      addSettingTab() {}
      addRibbonIcon(icon, title) { ribbons.push({icon, title}); }
      addCommand(command) { commands.push(command); }
      registerView() {}
      registerObsidianProtocolHandler(action, handler) { protocols.set(action, handler); }
      registerMarkdownCodeBlockProcessor(name) { processors.push(name); }
      registerInterval() {}
    },
    PluginSettingTab: class {}, Modal: class {}, Setting: class {}, ItemView: class {}, MarkdownRenderChild: class {}, TFile,
    Notice: class { constructor(text) { notices.push(text); } },
    parseYaml: parse, getFrontMatterInfo: frontmatter
  };
  const sandboxRequire = name => name === "obsidian" ? obsidian : name === "@electron/remote"
    ? { require: () => ({ evict() {}, request: async () => ({ status: 200, headers: {}, text: "{}" }) }) } : require(name);
  const sandbox = { require: sandboxRequire, module: { exports: {} }, console, setTimeout, window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(pluginDir, "main.js"), "utf8"), sandbox);
  const plugin = new sandbox.module.exports();
  plugin.manifest = { id: "media-library", dir: path.relative(path.parse(pluginDir).root, pluginDir) };
  plugin.app = {
    secretStorage: { getSecret: name => secrets.get(name) ?? null },
    vault: {
      getName: () => "media-library",
      adapter: { getBasePath: () => path.parse(pluginDir).root },
      getMarkdownFiles: () => [...files.values()].filter(f => f.path.endsWith(".md")),
      getAbstractFileByPath: target => files.get(target),
      createFolder: async target => { files.set(target, { path: target }); },
      create: async (target, text) => {
        const file = new TFile(target); files.set(target, file); contents.set(target, text); return file;
      },
      read: async file => contents.get(file.path)
    },
    fileManager: {
      processFrontMatter: async (file, change) => {
        const text = contents.get(file.path), info = frontmatter(text), fm = parse(info.frontmatter);
        change(fm);
        contents.set(file.path, text.replace(/^---\n[\s\S]*?\n---/, `---\n${JSON.stringify(fm)}\n---`));
      }
    },
    workspace: { onLayoutReady() {} }
  };
  let libraryText = initialLibrary;
  const { LibraryStore } = require("../library-store");
  plugin.createLibraryStore = () => new LibraryStore("memory-library.json", { io: {
    read: async () => libraryText,
    write: async (text, expected) => { assert.equal(libraryText, expected); libraryText = text; }
  } });
  let historyText = initialHistory;
  plugin.createHistoryStore = () => new plugin.historyModule.HistoryStore("memory-history.json", { required: plugin.state.historyStorage === 1, io: {
    read: async () => historyText,
    write: async (text, expected) => { assert.equal(historyText, expected); historyText = text; }
  } });
  plugin.app.workspace.openLinkText = async () => {};
  plugin.legacyEntries = async () => [];
  plugin.prepareDashboardStorage = async () => {};
  plugin.retireDashboardFiles = async () => {};
  await plugin.onload();
  plugin.settings.username = "alice";
  const makeBangumiClient = plugin.client.bind(plugin);
  const collection = { subject_id: 42, subject_type: subjectType, type: 3, rate: 7, ep_status: 1, vol_status: 0,
    subject: { name: "Example", name_cn: "示例作品", eps: 2, volumes: 3 } };
  const episodes = [
    { episode: { id: 11, sort: 1, type: 0, name: "one" }, type: 2 },
    { episode: { id: 12, sort: 2, type: 0, name: "two" }, type: 0 }
  ];
  const writes = [];
  const client = {
    username: "alice",
    get token() { return plugin.secret("bangumiSecret", "Bangumi"); },
    verifyIdentity: async () => ({ username: "alice" }),
    collections: async () => [collection],
    collection: async () => JSON.parse(JSON.stringify(collection)),
    episodes: async () => JSON.parse(JSON.stringify(episodes)),
    cancelWebEpisode: async () => {},
    write: async (id, plan) => {
      writes.push(plan);
      if (plan.patch.rate !== undefined) collection.rate = plan.patch.rate;
      if (plan.patch.type !== undefined) collection.type = plan.patch.type;
      if (plan.patch.ep_status !== undefined) collection.ep_status = plan.patch.ep_status;
      if (plan.patch.vol_status !== undefined) collection.vol_status = plan.patch.vol_status;
      for (const update of plan.episodeChanges) episodes.find(row => row.episode.id === update.id).type = update.type;
      if (plan.episodeChanges.length) collection.ep_status = episodes.filter(row => row.type === 2).length;
    }
  };
  plugin.client = () => client;
  return { plugin, collection, episodes, contents, files, notices, saved, client, writes, secrets, makeBangumiClient, ribbons, commands, processors, protocols, get libraryText() { return libraryText; }, get historyText() { return historyText; } };
}

test("核对协议只读定位作品与具体活动，已删除和缓存缺失记录仍可打开", async () => {
  const h = await harness(), event = { id: 10, createdAt: 1700000000, cat: 3, detail: { version: 1, action: "看过", subjects: [{ id: 42, title: "已移出收藏的历史作品", type: 2 }] } };
  const source = { uid: 7, username: "alice", offset: 8, events: { 10: event } };
  h.plugin.activityCache = { version: 1, bindings: { alice: "7" }, accounts: { 7: source } };
  const opened = [];
  h.plugin.openHome = async () => ({ view: { showHistoryTarget: async (...args) => opened.push(args) } });
  const before = JSON.stringify({ library: h.libraryText, source, baselines: h.plugin.state.baselines });
  const params = { action: "media-library", vault: "media-library", uid: "7", subject: "42", event: "10" };
  assert.equal(h.protocols.size, 1); await h.protocols.get("media-library")(params);
  assert.equal(opened[0][0], 42); assert.equal(opened[0][1], 10); assert.equal(opened[0][2].title, "已移出收藏的历史作品"); assert.equal(opened[0][3].deleted, false);
  const { vault, ...routedParams } = params;
  await h.protocols.get("media-library")(routedParams);
  assert.equal(opened[1][1], 10); // Obsidian strips vault after selecting the vault.
  assert.equal(JSON.stringify({ library: h.libraryText, source, baselines: h.plugin.state.baselines }), before); assert.equal(h.writes.length, 0); assert.equal(h.historyText, null);
  const row = h.plugin.completionHistory.activityRows(source)[0]; await h.plugin.editHistory(row, { deleted: true });
  source.events = {};
  await h.protocols.get("media-library")(params); assert.equal(opened[2][3].deleted, true); assert.equal(opened[2][1], 10);
  assert.equal(h.writes.length, 0);
});

test("核对链接拒绝错库、错账号、错作品活动和写入参数，不自动联网或修改配置", async () => {
  const h = await harness(), source = { uid: 7, offset: 8, events: { 10: { id: 10, createdAt: 1700000000, cat: 3,
    detail: { version: 1, action: "看过", subjects: [{ id: 42, title: "甲" }] } } } };
  h.plugin.activityCache = { version: 1, bindings: { alice: "7" }, accounts: { 7: source } };
  let opened = 0; h.plugin.openHome = async () => { opened++; };
  const params = { vault: "media-library", uid: "7", subject: "42", event: "10" }, before = JSON.stringify(h.plugin.state);
  for (const changes of [{ vault: "other" }, { uid: "8" }, { subject: "43" }, { event: "99" }, { subject: "1.5" }, { delete: "true" }]) {
    await assert.rejects(h.plugin.openHistoryLink({ ...params, ...changes }));
  }
  await h.protocols.get("media-library")({ ...params, uid: "8" }); assert.match(h.notices.at(-1), /另一个 Bangumi 账号/);
  assert.equal(opened, 0); assert.equal(JSON.stringify(h.plugin.state), before); assert.equal(h.writes.length, 0);
});

test("本地活动修正接入独立存储，跨缓存同步与重载保留，不请求 Bangumi 写入", async () => {
  const h = await harness(), event = { id: 10, createdAt: 1700000000, cat: 3, detail: { version: 1, action: "看过", subjects: [{ id: 42, title: "测试" }] } };
  const source = { uid: 7, username: "alice", offset: 8, events: { 10: event }, complete: true, detailsVersion: 1 };
  h.plugin.activityCache = { version: 1, bindings: { alice: "7" }, accounts: { 7: source } };
  const before = JSON.stringify({ source, baselines: h.plugin.state.baselines, library: h.libraryText });
  const row = h.plugin.completionHistory.activityRows(source)[0];
  await h.plugin.editHistory(row, { deleted: true });
  assert.equal(h.plugin.state.historyStorage, 1); assert.equal(JSON.parse(h.historyText).edits[row.key].deletedAt !== null, true);
  assert.equal(JSON.stringify({ source, baselines: h.plugin.state.baselines, library: h.libraryText }), before); assert.equal(h.writes.length, 0);
  h.plugin.unloaded = true;
  await assert.rejects(h.plugin.editHistory(row, { deleted: false }), /插件已重载/); h.plugin.unloaded = false;
  const fresh = JSON.parse(JSON.stringify(source));
  assert.equal(h.plugin.completionHistory.buildHistory(fresh, [], h.plugin.history.read()).records.length, 0);
  const reload = await harness({ initialSaved: h.saved.at(-1), initialLibrary: h.libraryText, initialHistory: h.historyText });
  assert.equal(reload.plugin.historyAccount().uid, 7, "缓存缺失时使用上次已验证的本地账号关联");
  assert.equal(reload.plugin.completionHistory.activityRows(reload.plugin.historyAccount(), reload.plugin.history.read())[0].deleted, true);
  reload.plugin.settings.username = "bob";
  assert.equal(reload.plugin.historyAccount(), null); await assert.rejects(reload.plugin.editHistory(row, { deleted: false }), /账号或活动/);
});

test("已存在活动修正文件丢失时，阻止未修正历史和编辑，不自动新建空文件", async () => {
  const h = await harness({ initialSaved: { historyStorage: 1 } });
  assert.match(h.plugin.historyError, /文件缺失/);
  await assert.rejects(h.plugin.editHistory({}, { deleted: true }), /文件缺失/);
  assert.equal(h.historyText, null);
});

test("已启用集中存储后文件缺失，启动停止而不创建空库", async () => {
  await assert.rejects(harness({ initialSaved: { libraryStorage: 1 } }), /数据文件缺失/);
});

test("在看的分集作品同步时保存本篇首播日期，改为其他状态后清除", async () => {
  const h = await harness();
  h.episodes[0].episode.airdate = "2026-10-01"; h.episodes[1].episode.airdate = "2026-10-08";
  h.episodes.push({ episode: { id: 13, sort: 1, type: 1, name: "sp", airdate: "2026-10-02" }, type: 0 });
  await h.plugin.syncAll(true);
  assert.deepEqual({ ...(await h.plugin.notes())[0].fm.episode_airdates }, { 11: "2026-10-01", 12: "2026-10-08" });
  h.episodes[1].episode.airdate = "2026-10-15";
  await h.plugin.loadSubjectDetail(42);
  assert.equal((await h.plugin.notes())[0].fm.episode_airdates[12], "2026-10-15", "打开详情未刷新首播日");
  h.episodes[1].episode.airdate = "2026-10-22";
  await h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 2 }, 0);
  const acted = (await h.plugin.notes())[0].fm;
  assert.equal(acted.episode_airdates[12], "2026-10-22", "章节写入后未刷新首播日");
  assert.deepEqual([...acted.watched_episode_ids], [11, 12]);
  const secretName = h.plugin.settings.bangumiSecret;
  h.plugin.settings.bangumiSecret = ""; h.episodes[1].episode.airdate = "2026-10-29";
  await h.plugin.syncAll(false);
  assert.equal((await h.plugin.notes())[0].fm.episode_airdates[12], "2026-10-22", "无 Token 刷新不应清除或改动首播日");
  h.plugin.settings.bangumiSecret = secretName;
  h.collection.type = 2;
  await h.plugin.syncAll(true);
  assert.equal((await h.plugin.notes())[0].fm.episode_airdates, undefined);
});

test("首次同步集中保存动画，重复同步不创建文件并保留自定义与订阅", async () => {
  const h = await harness();
  await h.plugin.syncAll(true);
  const notes = await h.plugin.notes(), note = notes[0];
  assert.equal(notes.length, 1);
  assert.equal(note.fm.status, "在看");
  assert.deepEqual([...note.fm.watched_episode_ids], [11]);
  await h.plugin.updateEntry(note, fm => {
    fm.rss_enabled = true; fm.download_folder = "Custom"; fm.custom = "保留";
  });
  assert.equal(h.files.size, 0);
  h.collection.rate = 9;
  await h.plugin.syncAll(true);
  const updated = (await h.plugin.notes())[0];
  assert.equal((await h.plugin.notes()).length, 1);
  assert.equal(updated.fm.score, 9);
  assert.equal(updated.fm.download_folder, "Custom");
  assert.equal(updated.fm.custom, "保留");
  assert.equal(updated.fm.rss_enabled, true);
  assert.equal(h.files.size, 0);
});

test("自动刷新保留本地待回写，手动同步按集写入并核对", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { fm.watched_episode_ids = [11, 12]; });
  await h.plugin.syncAll(false);
  assert.equal((await h.plugin.notes())[0].fm.sync_state, "待回写");
  assert.equal(h.writes.length, 0);
  await h.plugin.syncAll(true);
  assert.equal(h.writes.length, 1);
  assert.equal((await h.plugin.notes())[0].fm.watched_episodes, 2);
  assert.equal((await h.plugin.notes())[0].fm.sync_state, "已同步");
});

test("只注册一个 Bangumi 看板入口，不注册感想、下载、上传或 Markdown 首页", async () => {
  const h = await harness();
  assert.equal(h.ribbons.length, 1);
  assert.equal(h.ribbons[0].title, "打开 AnimeStream");
  assert.equal(h.processors.length, 0);
  assert.equal(h.commands.some(c => ["archive", "archive-subject", "media-folder", "rss-edit", "rss-apply"].includes(c.id)), false);
  assert.equal(h.plugin.openSubjectNote, undefined);
});

test("连续打开看板只创建一个标签页，之后复用已有标签页", async () => {
  const h = await harness(), leaves = []; let created = 0, reveals = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  h.plugin.app.workspace.getLeavesOfType = () => leaves;
  h.plugin.app.workspace.getLeaf = () => { created++; return { view: { showSubject: async () => {} }, setViewState: async function() { await gate; leaves.push(this); } }; };
  h.plugin.app.workspace.revealLeaf = async () => { reveals++; };
  const jobs = [h.plugin.openHome(), h.plugin.openHome()];
  release(); await Promise.all(jobs); await h.plugin.openHome();
  assert.equal(created, 1); assert.equal(leaves.length, 1); assert.equal(reveals, 3);
  let detached = false;
  leaves.push({ detach() { detached = true; leaves.pop(); } });
  await h.plugin.openHome(); assert.equal(detached, true); assert.equal(leaves.length, 1);
});

test("远端接受后集中数据落盘失败，不推进本地状态或同步基线", async () => {
  const h = await harness(); await h.plugin.syncAll(false);
  const before = JSON.stringify(h.plugin.state.baselines), original = h.plugin.library.io.write;
  h.plugin.library.io.write = async () => { throw new Error("disk full"); };
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "status", value: "已看" }, "在看"), /Bangumi 已接收修改/);
  assert.equal(h.writes.length, 1); assert.equal(h.collection.type, 2);
  assert.equal((await h.plugin.notes())[0].fm.status, "在看");
  assert.equal(JSON.stringify(h.plugin.state.baselines), before);
  h.plugin.library.io.write = original;
});

test("字段冲突时两端保留、不发起写入", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { fm.score = 9; });
  h.collection.rate = 8;
  await h.plugin.syncAll(true);
  assert.equal((await h.plugin.notes())[0].fm.sync_state, "冲突");
  assert.equal((await h.plugin.notes())[0].fm.score, 9);
  assert.equal(h.collection.rate, 8);
  assert.equal(h.writes.length, 0);
});

test("写入失败保留本地修改与原基线", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const note = (await h.plugin.notes())[0], baseline = JSON.stringify(h.plugin.state.baselines);
  await h.plugin.updateEntry(note, fm => { fm.score = 10; });
  h.client.write = async () => { throw new Error("network with secret"); };
  await h.plugin.syncAll(true);
  assert.equal((await h.plugin.notes())[0].fm.score, 10);
  assert.equal((await h.plugin.notes())[0].fm.sync_state, "同步失败");
  assert.equal(JSON.stringify(h.plugin.state.baselines), baseline);
  assert.equal(h.notices.some(n => n.includes("network with secret")), false);
});

test("无 Token 的刷新不会吞掉本地剧集修改", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { fm.watched_episode_ids = [11, 12]; });
  h.plugin.settings.bangumiSecret = "";
  await h.plugin.syncAll(false);
  assert.equal((await h.plugin.notes())[0].fm.sync_state, "待授权");
  assert.deepEqual([...(await h.plugin.notes())[0].fm.watched_episode_ids], [11, 12]);
  assert.equal(h.plugin.state.baselines["alice:42"].episodes[12], 0);
});

test("同步中收藏数据发生修改时拒绝覆盖", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { fm.score = 10; });
  await assert.rejects(h.plugin.commitNote(note, h.collection, h.episodes, core.snapshot(h.collection, h.episodes), "已同步",
    { status: "在看", score: 7, watched_episode_ids: [11] }), /同步期间发生修改/);
  assert.equal((await h.plugin.notes())[0].fm.score, 10);
});

test("设置持久化只保存密钥名称，不包含凭证", async () => {
  const h = await harness();
  h.secrets.set("qbittorrent-password", "fake-qbit-password");
  h.plugin.settings.qbitSecret = "qbittorrent-password";
  h.plugin.settings.qbitUrl = "http://localhost:8080";
  assert.equal(h.makeBangumiClient().token, "fake-token");
  assert.equal(h.plugin.qbitClient().password, "fake-qbit-password");
  await h.plugin.save();
  const saved = JSON.stringify(h.saved);
  assert.equal(h.saved.at(-1).settings.bangumiSecret, "bangumi-ack");
  assert.equal(h.saved.at(-1).settings.qbitSecret, "qbittorrent-password");
  assert.equal(saved.includes("fake-token"), false);
  assert.equal(saved.includes("fake-qbit-password"), false);
});

test("插件重新创建后使用已保存的密钥引用读取 Token", async () => {
  const h = await harness();
  h.secrets.set("custom-bangumi", "fake-custom-token");
  h.plugin.settings.bangumiSecret = "custom-bangumi";
  await h.plugin.save();
  const restarted = await harness({ initialSaved: h.saved.at(-1), initialLibrary: h.libraryText, secrets: h.secrets });
  assert.equal(restarted.makeBangumiClient().token, "fake-custom-token");
  assert.equal(restarted.plugin.session, undefined);
});

test("替换同名密钥后新连接读取最新值，不缓存过期 Token", async () => {
  const h = await harness();
  const existing = h.makeBangumiClient();
  h.secrets.set("bangumi-ack", "fake-rotated-token");
  assert.equal(h.makeBangumiClient().token, "fake-rotated-token");
  assert.equal(existing.token, "fake-token");
});

test("未选密钥允许匿名读取，已选密钥缺失则拒绝静默降级", async () => {
  const h = await harness();
  h.secrets.delete("bangumi-ack");
  assert.throws(() => h.makeBangumiClient(), /不存在或为空/);
  h.plugin.settings.bangumiSecret = "";
  assert.equal(h.makeBangumiClient().token, "");
  await assert.rejects(h.makeBangumiClient().verifyIdentity(), /钥匙串密钥/);
});

test("空密钥与不可用钥匙串提供明确错误", async () => {
  const h = await harness();
  h.secrets.set("bangumi-ack", "  ");
  assert.throws(() => h.makeBangumiClient(), /不存在或为空/);
  delete h.plugin.app.secretStorage;
  assert.throws(() => h.makeBangumiClient(), /1.11.4/);
});

test("读取钥匙串异常不把底层敏感内容带入提示", async () => {
  const h = await harness();
  h.plugin.app.secretStorage.getSecret = () => { throw new Error("fake-secret-in-error"); };
  await h.plugin.run(() => h.makeBangumiClient());
  assert.equal(h.notices.some(n => n.includes("密钥读取失败")), true);
  assert.equal(h.notices.some(n => n.includes("fake-secret-in-error")), false);
});

test("qBittorrent 密码保留前后空格，清空选择支持无密码连接", async () => {
  const h = await harness();
  h.secrets.set("qbit", " fake-password ");
  h.plugin.settings.qbitUrl = "http://localhost:8080";
  h.plugin.settings.qbitSecret = "qbit";
  assert.equal(h.plugin.qbitClient().password, " fake-password ");
  h.plugin.settings.qbitSecret = "";
  assert.equal(h.plugin.qbitClient().password, "");
});

test("qBittorrent API只保存钥匙串引用，新连接读取最新密钥，下载根目录使用AnimeStream", async () => {
  const h=await harness(), p=h.plugin;
  Object.assign(p.settings,{qbitUrl:"http://127.0.0.1:8070",qbitAuthMode:"api-key",qbitApiKeySecret:"qbit-api"});
  h.secrets.set("qbit-api","qbt_"+"A".repeat(28));assert.equal(p.qbitClient().apiKey,"qbt_"+"A".repeat(28));
  h.secrets.set("qbit-api","qbt_"+"B".repeat(28));assert.equal(p.qbitClient().apiKey,"qbt_"+"B".repeat(28));
  await p.save();assert(!JSON.stringify(h.saved).includes("qbt_"));
  assert.equal(p.settings.downloadRoot,path.join(p.app.vault.adapter.getBasePath(),"AnimeStream"));
  h.secrets.delete("qbit-api");assert.throws(()=>p.qbitClient(),/不存在或为空/);
});

test("qBittorrent连接测试保存摘要不保存任务与密钥，配置变化或认证失败不显示新成功",async()=>{
  const h=await harness(),p=h.plugin,info={version:"v5.2.3.10",apiVersion:"2.14.1",torrentCount:2,ruleCount:0,feedCount:0};
  let calls=0,finish;p.qbitClient=()=>({base:"http://127.0.0.1:8070",authMode:"api-key",connectionInfo:()=>{calls++;return new Promise(r=>finish=r);}});
  const first=p.testQbitConnection();await p.testQbitConnection();assert.equal(calls,1);finish(info);await first;
  assert.equal(p.state.qbitCheck.torrentCount,2);assert.equal(p.qbitConnecting,false);
  const next=p.testQbitConnection();p.settings.qbitUrl="http://localhost:9000";finish(info);await assert.rejects(next,/配置已变化/);
  assert.equal(p.qbitConnecting,false);assert.notEqual(p.state.qbitCheck.settings,p.qbitSettingsIdentity());
  p.qbitClient=()=>{throw new p.core.LibraryError("密钥缺失");};await assert.rejects(p.testQbitConnection(),/密钥缺失/);
  assert.equal(p.qbitConnectionError,"密钥缺失");assert.equal(p.qbitConnecting,false);
});

test("点击看过只回写收藏状态，保留未提交的本地评分", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { fm.score = 9; });
  await h.plugin.applyBangumiAction(42, { kind: "status", value: "已看" }, "在看");
  assert.equal(h.writes.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[0])), { patch: { type: 2 }, episodeChanges: [] });
  const updated = (await h.plugin.notes())[0].fm;
  assert.equal(updated.status, "已看");
  assert.equal(updated.score, 9);
  assert.equal(updated.sync_state, "待回写");
  assert.equal(h.collection.rate, 7);
  assert.equal(h.plugin.state.baselines["alice:42"].score, 7);
});

test("直接标记和取消某集看过，均只写目标剧集并更新本地", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  await h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 2 }, 0);
  assert.equal(h.episodes[1].type, 2);
  assert.deepEqual([...(await h.plugin.notes())[0].fm.watched_episode_ids], [11, 12]);
  await h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 0 }, 2);
  assert.equal(h.episodes[1].type, 0);
  assert.equal(h.episodes[0].type, 2);
  assert.equal(h.collection.type, 3);
  assert.deepEqual([...(await h.plugin.notes())[0].fm.watched_episode_ids], [11]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes.map(p => p.episodeChanges))), [
    [{ id: 12, type: 2 }], [{ id: 12, type: 0 }]
  ]);
});

test("单集想看与抛弃回写并核对，其他章节和评分不变", async () => {
  const h = await harness(); await h.plugin.syncAll(false);
  for (const [value, previous] of [[1, 0], [3, 1]]) {
    await h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value }, previous);
    assert.equal(h.episodes[1].type, value);
    assert.equal(h.plugin.state.baselines["alice:42"].episodes[12], value);
    assert.equal((await h.plugin.notes())[0].fm.score, 7);
    assert.equal(h.episodes[0].type, 2);
  }
  assert.ok(h.writes.every(plan => Object.keys(plan.patch).length === 0 && plan.episodeChanges.length === 1));
});

test("看到范围同步并核对，保留特别篇、后续已看与范围外本地待回写", async () => {
  const h = await harness();
  h.episodes.push({ episode: { id: 13, sort: 3, type: 0 }, type: 2 }, { episode: { id: 14, sort: 0.5, type: 1 }, type: 1 });
  await h.plugin.syncAll(false);
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { fm.score = 9; fm.watched_episode_ids = [11]; });
  await h.plugin.applyBangumiAction(42, { kind: "episode_until", id: 12 }, { 11: 2, 12: 0 });
  const fm = (await h.plugin.notes())[0].fm;
  assert.deepEqual(h.writes[0].episodeChanges, [{ id: 12, type: 2 }]);
  assert.deepEqual(fm.watched_episode_ids, [11, 12]); assert.equal(fm.score, 9);
  assert.equal(h.episodes[2].type, 2); assert.equal(h.episodes[3].type, 1);
  assert.equal(h.plugin.state.baselines["alice:42"].episodes[13], 2);
  assert.equal(h.plugin.state.baselines["alice:42"].score, 7);
  assert.equal(fm.sync_state, "待回写");
});

test("看到范围中远端已有变化时整批停止，部分发送失败不推进基线", async () => {
  const h = await harness(); await h.plugin.syncAll(false);
  const before = h.libraryText, baseline = JSON.stringify(h.plugin.state.baselines);
  h.episodes[0].type = 3;
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "episode_until", id: 12 }, { 11: 2, 12: 0 }), /范围已经变化/);
  assert.equal(h.writes.length, 0); assert.equal(h.libraryText, before);
  h.episodes[0].type = 0;
  h.client.write = async () => { h.episodes[0].type = 2; throw new core.LibraryError("中途失败"); };
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "episode_until", id: 12 }, { 11: 0, 12: 0 }), /批量章节修改未能完成/);
  assert.equal(h.libraryText, before); assert.equal(JSON.stringify(h.plugin.state.baselines), baseline);
});

test("直接取消一集时保留另一集的本地待回写修改", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { fm.watched_episode_ids = [11, 12]; });
  await h.plugin.applyBangumiAction(42, { kind: "episode", id: 11, value: 0 }, 2);
  const fm = (await h.plugin.notes())[0].fm;
  assert.deepEqual([...fm.watched_episode_ids], [12]);
  assert.equal(fm.sync_state, "待回写");
  assert.equal(h.episodes[1].type, 0);
  assert.equal(h.plugin.state.baselines["alice:42"].episodes[12], 0);
});

test("API 已取消但网页兼容同步曾失败时，只补做目标章节的幂等撤销", async () => {
  const h = await harness(); await h.plugin.syncAll(false);
  h.episodes[0].type = 0; h.collection.ep_status = 0;
  const removed = [];
  h.client.cancelWebEpisode = async id => { removed.push(id); };
  await h.plugin.applyBangumiAction(42, { kind: "episode", id: 11, value: 0 }, 2);
  assert.deepEqual(removed, [11]);
  assert.equal(h.writes.length, 0);
  assert.deepEqual([...(await h.plugin.notes())[0].fm.watched_episode_ids], []);
  assert.equal(h.plugin.state.baselines["alice:42"].episodes[11], 0);
});

test("其他字段有冲突时仍可同步所点击剧集，冲突与原基线保留", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { fm.score = 9; });
  h.collection.rate = 8;
  await h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 2 }, 0);
  const fm = (await h.plugin.notes())[0].fm;
  assert.equal(fm.score, 9);
  assert.equal(fm.sync_state, "冲突");
  assert.equal(h.plugin.state.baselines["alice:42"].score, 7);
  assert.equal(h.collection.rate, 8);
  assert.equal(h.episodes[1].type, 2);
});

test("目标剧集在远端已变化时拒绝用旧页面覆盖", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  h.episodes[1].type = 3;
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 2 }, 0), /已经变化/);
  assert.equal(h.writes.length, 0);
  assert.equal(h.episodes[1].type, 3);
  assert.equal(h.plugin.busy, false);
});

test("重复点击已达成的状态不重复发送写请求", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  h.collection.type = 2;
  await h.plugin.applyBangumiAction(42, { kind: "status", value: "已看" }, "在看");
  assert.equal(h.writes.length, 0);
  assert.equal((await h.plugin.notes())[0].fm.status, "已看");
});

test("即时写入失败不提前更新本地或基线", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const base = JSON.stringify(h.plugin.state.baselines);
  h.client.write = async () => { throw new Error("fake network failure"); };
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 2 }, 0));
  assert.deepEqual([...(await h.plugin.notes())[0].fm.watched_episode_ids], [11]);
  assert.equal(JSON.stringify(h.plugin.state.baselines), base);
  assert.equal(h.plugin.busy, false);
});

test("写后核对不一致时不记录同步成功", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const base = JSON.stringify(h.plugin.state.baselines);
  h.client.write = async () => {};
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "status", value: "已看" }, "在看"), /本地核对未完成/);
  assert.equal((await h.plugin.notes())[0].fm.status, "在看");
  assert.equal(JSON.stringify(h.plugin.state.baselines), base);
});

test("操作进行中拒绝重复点击，只提交一次", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const write = h.client.write;
  h.client.write = async (...args) => { await gate; return write(...args); };
  const first = h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 2 }, 0);
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 2 }, 0), /正在同步/);
  release();
  await first;
  assert.equal(h.writes.length, 1);
});

test("网络期间发生笔记编辑时保留用户内容，不推进基线", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const note = (await h.plugin.notes())[0], base = JSON.stringify(h.plugin.state.baselines);
  const write = h.client.write;
  h.client.write = async (...args) => {
    await write(...args);
    await h.plugin.updateEntry(note, fm => { fm.score = 10; });
  };
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 2 }, 0), /本地核对未完成/);
  assert.equal((await h.plugin.notes())[0].fm.score, 10);
  assert.equal(JSON.stringify(h.plugin.state.baselines), base);
  assert.equal(h.episodes[1].type, 2);
});

test("缺少基线或账号不符时即时操作不会写入", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  delete h.plugin.state.baselines["alice:42"];
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "status", value: "已看" }, "在看"), /缺少同步记录/);
  h.plugin.settings.username = "another-account";
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "status", value: "已看" }, "在看"), /账号/);
  assert.equal(h.writes.length, 0);
});

test("打开动画详情只读取进度，不触发回写", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const note = (await h.plugin.notes())[0], original = JSON.stringify(note);
  const detail = await h.plugin.loadSubjectDetail(42);
  assert.equal(detail.collection.subject_id, 42);
  assert.equal(detail.episodes.length, 2);
  assert.equal(h.writes.length, 0);
  assert.equal(JSON.stringify((await h.plugin.notes())[0]), original);
});

test("打开详情时身份、收藏和章节同时请求，身份不符时不使用读到的数据", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  const gates = {}, started = [];
  const gate = name => new Promise(resolve => { started.push(name); gates[name] = resolve; });
  h.plugin.client = () => ({ username: "alice", verifyIdentity: () => gate("me").then(() => ({ username: "alice" })),
    collection: () => gate("collection").then(() => JSON.parse(JSON.stringify(h.collection))),
    episodes: () => gate("episodes").then(() => JSON.parse(JSON.stringify(h.episodes))) });
  const pending = h.plugin.loadSubjectDetail(42);
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(started.sort(), ["collection", "episodes", "me"]);
  gates.episodes(); gates.collection(); gates.me();
  assert.equal((await pending).episodes.length, 2);
  h.plugin.client = () => ({ username: "alice", verifyIdentity: async () => { throw new Error("身份不符"); },
    collection: async () => JSON.parse(JSON.stringify(h.collection)), episodes: async () => { throw new Error("不应等待"); } });
  await assert.rejects(h.plugin.loadSubjectDetail(42), /身份不符/);
  assert.equal(h.writes.length, 0);
});

test("旧的评分与批量编辑命令已移除，即时操作保留已有评分", async () => {
  const h = await harness(); await h.plugin.syncAll(true);
  assert.equal(h.commands.some(c => c.id === "progress"), false);
  assert.equal(typeof h.plugin.editProgress, "undefined");
  await h.plugin.applyBangumiAction(42, { kind: "status", value: "已看" }, "在看");
  assert.equal(h.writes.at(-1).patch.rate, undefined);
  assert.equal((await h.plugin.notes())[0].fm.score, 7);
});

test("集中导入五种收藏不创建分类目录，保留既有下载属性", async () => {
  const h = await harness(); await h.plugin.syncAll(false);
  const old = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(old, fm => { fm.download_folder = "保留目录"; });
  const collections = [2, 1, 3, 4, 6].map((type, i) => ({ ...h.collection, subject_id: 42 + i, subject_type: type }));
  h.client.collections = async () => collections;
  const chapterRequests = [];
  h.client.episodes = async id => { chapterRequests.push(id); return h.episodes; };
  await h.plugin.syncAll(false);
  const notes = await h.plugin.notes();
  assert.equal(notes.length, 5);
  assert.deepEqual([...notes].map(n => n.fm.media_type).sort(), ["anime", "book", "game", "music", "real"]);
  assert.equal([...h.files.keys()].some(p => /^(Anime|Books|Games|Music|Real)\//.test(p)), false);
  assert.deepEqual(chapterRequests, [42, 44, 46]);
  for (const note of notes.filter(n => n.fm.media_type !== "anime")) {
    assert.equal(note.fm.rss_enabled, undefined);
    assert.equal(note.fm.download_folder, undefined);
  }
  assert.equal(notes.find(n => n.fm.bgm_id === 42).fm.download_folder, "保留目录");
  assert.equal(h.files.size, 0);
  assert.equal(h.writes.length, 0);
});

test("书籍导入与详情不访问章节接口，话数和卷数可双向独立合并", async () => {
  const h = await harness({ subjectType: 1 });
  h.client.episodes = async () => { throw new Error("书籍不应调用章节接口"); };
  await h.plugin.syncAll(false);
  let note = (await h.plugin.notes())[0];
  assert.equal(note.fm.status, "在读");
  assert.equal(note.fm.chapters_read, 1);
  assert.equal(note.fm.volumes_read, 0);
  assert.equal(note.fm.volumes_total, 3);
  assert.equal(note.fm.watched_episode_ids, undefined);
  const detail = await h.plugin.loadSubjectDetail(42);
  assert.equal(detail.episodes, undefined);
  await h.plugin.updateEntry(note, fm => { fm.chapters_read = 5; });
  h.collection.vol_status = 2;
  await h.plugin.syncAll(false);
  assert.equal((await h.plugin.notes())[0].fm.sync_state, "待回写");
  assert.equal(h.writes.length, 0);
  await h.plugin.syncAll(true);
  note = (await h.plugin.notes())[0];
  assert.equal(note.fm.chapters_read, 5);
  assert.equal(note.fm.volumes_read, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[0].patch)), { ep_status: 5 });
});

test("书籍即时修改只提交选定计数，保留另一个计数与评分的本地修改", async () => {
  const h = await harness({ subjectType: 1 }); await h.plugin.syncAll(false);
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { fm.volumes_read = 3; fm.score = 9; });
  h.collection.rate = 8;
  await h.plugin.applyBangumiAction(42, { kind: "book", field: "chapters_read", value: 0 }, 1);
  const fm = (await h.plugin.notes())[0].fm;
  assert.equal(fm.chapters_read, 0);
  assert.equal(fm.volumes_read, 3);
  assert.equal(fm.score, 9);
  assert.equal(fm.sync_state, "冲突");
  assert.equal(h.plugin.state.baselines["alice:42"].score, 7);
  assert.equal(h.plugin.state.baselines["alice:42"].volumes_read, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[0])), { patch: { ep_status: 0 }, episodeChanges: [] });
});

test("书籍远端冲突、非法数值、写后核对失败均不会静默覆盖", async () => {
  const h = await harness({ subjectType: 1 }); await h.plugin.syncAll(false);
  const before = JSON.stringify(h.plugin.state.baselines);
  h.collection.ep_status = 9;
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "book", field: "chapters_read", value: 2 }, 1), /已经变化/);
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "book", field: "volumes_read", value: -1 }, 0), /非负整数/);
  assert.equal(h.writes.length, 0);
  h.client.write = async () => {};
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "book", field: "chapters_read", value: 10 }, 9), /核对未完成/);
  assert.equal(JSON.stringify(h.plugin.state.baselines), before);
  assert.equal((await h.plugin.notes())[0].fm.chapters_read, 1);
});

test("书籍写入期间编辑本地计数会保留用户内容并阻止基线前进", async () => {
  const h = await harness({ subjectType: 1 }); await h.plugin.syncAll(false);
  const note = (await h.plugin.notes())[0], before = JSON.stringify(h.plugin.state.baselines);
  const write = h.client.write;
  h.client.write = async (...args) => {
    await write(...args);
    await h.plugin.updateEntry(note, fm => { fm.volumes_read = 8; });
  };
  await assert.rejects(h.plugin.applyBangumiAction(42, { kind: "book", field: "chapters_read", value: 2 }, 1), /核对未完成/);
  assert.equal((await h.plugin.notes())[0].fm.volumes_read, 8);
  assert.equal(JSON.stringify(h.plugin.state.baselines), before);
});

test("音乐和三次元逐章标记与取消，状态采用各自语义", async () => {
  for (const subjectType of [3, 6]) {
    const h = await harness({ subjectType }); await h.plugin.syncAll(false);
    assert.equal((await h.plugin.notes())[0].fm.status, subjectType === 3 ? "在听" : "在看");
    await h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 2 }, 0);
    assert.equal(h.episodes[1].type, 2);
    await h.plugin.applyBangumiAction(42, { kind: "episode", id: 12, value: 0 }, 2);
    assert.equal(h.episodes[1].type, 0);
    assert.equal(h.writes.every(p => !("ep_status" in p.patch)), true);
  }
});

test("游戏同步收藏与评分，不请求章节或写入书籍进度", async () => {
  const h = await harness({ subjectType: 4 });
  h.client.episodes = async () => { throw new Error("游戏不应请求章节"); };
  await h.plugin.syncAll(false);
  assert.equal((await h.plugin.notes())[0].fm.status, "在玩");
  await h.plugin.loadSubjectDetail(42);
  await h.plugin.applyBangumiAction(42, { kind: "status", value: "玩过" }, "在玩");
  assert.equal((await h.plugin.notes())[0].fm.status, "玩过");
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[0])), { patch: { type: 2 }, episodeChanges: [] });
});

test("非动画条目不能进入 RSS 订阅编辑", async () => {
  const h = await harness({ subjectType: 1 }); await h.plugin.syncAll(false);
  await assert.rejects(h.plugin.editRss(42), /仅用于动画/);
});

test("旧版动画基线升级不会产生回写", async () => {
  const h = await harness(); await h.plugin.syncAll(false);
  delete h.plugin.state.baselines["alice:42"].subject_type;
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { delete fm.subject_type; });
  await h.plugin.syncAll(true);
  assert.equal(h.writes.length, 0);
  assert.equal((await h.plugin.notes())[0].fm.subject_type, 2);
  assert.equal((await h.plugin.notes())[0].fm.bgm_id, note.fm.bgm_id);
});

test("个人标签、吐槽和收藏时间独立拉取，保留本地待回写评分与自定义标签", async () => {
  const h = await harness(), p = h.plugin; await p.syncAll(false);
  const baseline = JSON.stringify(p.state.baselines);
  await p.updateEntry((await p.notes())[0], fm => { fm.score = 9; fm.tags = ["我的本地标签"]; });
  Object.assign(h.collection, { tags: ["纯爱", "校园青春成长"], comment: "第一行\n第二行", private: true, updated_at: "2026-10-22T23:52:46+08:00" });
  await p.syncAll(false);
  const fm = (await p.notes())[0].fm;
  assert.deepEqual(fm.bangumi_tags, ["纯爱", "校园青春成长"]);
  assert.equal(fm.bangumi_comment, "第一行\n第二行"); assert.equal(fm.bangumi_private, true);
  assert.equal(fm.collection_updated_at, h.collection.updated_at);
  assert.equal(fm.score, 9); assert.deepEqual(fm.tags, ["我的本地标签"]);
  assert.equal(fm.sync_state, "待回写"); assert.equal(h.writes.length, 0);
  assert.equal(JSON.stringify(p.state.baselines), baseline);
});

test("打开详情即保存个人资料，离线重载仍保留；空值清除与部分响应分别处理", async () => {
  const h = await harness(), p = h.plugin; await p.syncAll(false);
  Object.assign(h.collection, { tags: ["漫画"], comment: "本地保存的吐槽", private: false, updated_at: "2026-01-02T03:04:05+08:00" });
  const detail = await p.loadSubjectDetail(42);
  assert.equal(detail.note.fm.bangumi_comment, "本地保存的吐槽");
  const restarted = await harness({ initialSaved: h.saved.at(-1), initialLibrary: h.libraryText });
  assert.equal((await restarted.plugin.notes())[0].fm.bangumi_comment, "本地保存的吐槽");
  await p.storePersonalCollections([{ subject_id: 42, rate: 8 }], "alice");
  assert.equal((await p.notes())[0].fm.bangumi_comment, "本地保存的吐槽");
  await p.storePersonalCollections([{ subject_id: 42, tags: [], comment: "" }], "alice");
  const fm = (await p.notes())[0].fm;
  assert.deepEqual(fm.bangumi_tags, []); assert.equal(fm.bangumi_comment, ""); assert.equal(h.writes.length, 0);
});

test("个人资料批量保存验证整批，非法响应或错账号不留下部分更新", async () => {
  const h = await harness(), p = h.plugin; await p.syncAll(false);
  const before = h.libraryText;
  await assert.rejects(p.storePersonalCollections([{ subject_id: 42, tags: ["新标签"] }, { subject_id: 43, comment: 7 }], "alice"), /格式异常/);
  assert.equal(h.libraryText, before);
  await assert.rejects(p.storePersonalCollections([{ subject_id: 42, comment: "不应保存" }], "bob"), /账号/);
  await assert.rejects(p.storePersonalCollections([{ subject_id: 42 }, { subject_id: 42 }], "alice"), /重复/);
  assert.equal(h.libraryText, before); assert.equal(h.writes.length, 0);
});

test("个人资料保存失败不推进内存或基线，重复刷新不重写时间戳", async () => {
  const h = await harness(), p = h.plugin; await p.syncAll(false);
  const before = h.libraryText, base = JSON.stringify(p.state.baselines), write = p.library.io.write;
  p.library.io.write = async () => { throw new Error("disk full"); };
  await assert.rejects(p.storePersonalCollections([{ subject_id: 42, tags: ["纯爱"] }], "alice"), /disk full/);
  assert.equal(h.libraryText, before); assert.equal((await p.notes())[0].fm.bangumi_tags, undefined);
  assert.equal(JSON.stringify(p.state.baselines), base);
  p.library.io.write = write;
  await p.storePersonalCollections([{ subject_id: 42, tags: ["纯爱"] }], "alice");
  const saved = h.libraryText;
  assert.equal(await p.storePersonalCollections([{ subject_id: 42, tags: ["纯爱"] }], "alice"), 0);
  assert.equal(h.libraryText, saved);
});

test("每日放送刷新读取最新本地收藏，不回写收藏或基线，只更新放送页面", async () => {
  const h = await harness(); await h.plugin.syncAll(false);
  const before = h.libraryText, baseline = JSON.stringify(h.plugin.state.baselines);
  const panel = { screen: "broadcast", entries: [], renders: 0, renderBroadcast() { this.renders++; } };
  const other = { screen: "library", entries: ["保留"], renderBroadcast() {} };
  h.plugin.panels.add(panel); h.plugin.panels.add(other);
  let received;
  h.plugin.broadcast.refresh = async (entries, options) => { received = { entries, options }; };
  await h.plugin.refreshBroadcast({ force: true });
  assert.equal(received.entries[0].fm.bgm_id, 42); assert.equal(received.options.force, true);
  assert.equal(panel.entries[0].fm.bgm_id, 42); assert.equal(panel.renders, 2);
  assert.deepEqual(other.entries, ["保留"]); assert.equal(h.libraryText, before);
  assert.equal(JSON.stringify(h.plugin.state.baselines), baseline); assert.equal(h.writes.length, 0);
});

test("放送页读取本地收藏失败时保留缓存并提示，不请求远端", async () => {
  const h = await harness(), before = JSON.stringify(h.plugin.broadcast.data);
  let requests = 0;
  h.plugin.notes = async () => { throw new core.LibraryError("private body"); };
  h.plugin.broadcast.refresh = async () => requests++;
  await h.plugin.refreshBroadcast();
  assert.equal(requests, 0); assert.match(h.plugin.broadcast.error, /无法读取本地收藏/);
  assert.equal(JSON.stringify(h.plugin.broadcast.data), before);
  assert.equal(h.writes.length, 0);
});

test("手动放送刷新用临时通知报告结果，自动刷新安静，重复请求合并", async () => {
  const h = await harness(), p = h.plugin; await p.syncAll(false);
  h.notices.length = 0;
  let release, started, requests = 0;
  const ready = new Promise(r => started = r);
  p.broadcast.refresh = async () => { requests++; started(); await new Promise(r => release = r); };
  let settingsUpdates = 0;
  p.broadcastSettingsViews = new Set([{ el: { isConnected: true }, update() { settingsUpdates++; } }, { el: { isConnected: false }, update() { throw new Error("closed view"); } }]);
  const task = p.refreshBroadcast({ force: true });
  await ready;
  const second = p.refreshBroadcast({ force: true });
  assert.equal(p.broadcastRefreshing, true); assert.equal(requests, 1);
  release(); await Promise.all([task, second]);
  assert.equal(p.broadcastRefreshing, false); assert.equal(p.broadcastSettingsViews.size, 1);
  assert.equal(settingsUpdates, 2); assert.deepEqual(h.notices, [], "成功刷新不应弹出提示");
  p.broadcast.refresh = async () => { p.broadcast.error = "模拟网络超时"; };
  p.broadcast.data.updatedAt = 1;
  await p.refreshBroadcast({ force: true }); assert.match(h.notices.at(-1), /超时.*缓存/);
  const count = h.notices.length;
  await p.refreshBroadcast(); assert.equal(h.notices.length, count);
  p.notes = async () => { throw new Error("private response"); };
  await p.refreshBroadcast({ force: true }); assert.match(h.notices.at(-1), /无法读取本地收藏/);
  assert.equal(h.notices.join().includes("private response"), false);
  p.notes = async () => [];
  await p.refreshBroadcast({ force: true }); assert.equal(h.notices.at(-1), "当前没有在看的动画");
});

test("活动同步仅保存当前账号的最小元数据，切换配置后不展示旧账号", async () => {
  const h = await harness(), p = h.plugin, saved = [];
  const T = p.timeline;
  h.client.verifyIdentity = async () => ({ id: 7, username: "alice", time_offset: 8 });
  p.saveActivity = async () => { saved.push(JSON.stringify(p.activityCache)); };
  p.timeline = { ...T,
    syncTimeline: (a, c, options) => T.syncTimeline(a, c, { ...options, delay: async () => {} }),
    TimelineClient: class {
      constructor(username, uid) { this.username = username; this.uid = uid; }
      async page(until) { return until ? [] : [{ id: 20, createdAt: 1700000000, cat: 3 }, { id: 10, createdAt: 1600000000, cat: 4 }]; }
    }
  };
  await p.refreshActivity();
  assert.equal(p.activityAccount().complete, true);
  assert.equal(Object.keys(p.activityAccount().events).length, 2);
  assert.equal(p.activityRunning, false);
  assert.equal(saved.some(data => data.includes("fake-token")), false);
  assert.equal(p.activityRun, null);
  assert.equal(h.notices.length, 0, "补拉完成不应弹出提示");
  const count = h.notices.length;
  await p.refreshActivity({ quiet: true });
  assert.equal(h.notices.length, count);
  p.settings.username = "bob";
  assert.equal(p.activityAccount(), null);
});

test("手动暂停活动同步保存暂停状态，未返回的页面不会进入缓存", async () => {
  const h = await harness(), p = h.plugin, T = p.timeline;
  let release, started;
  const startedPromise = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  h.client.verifyIdentity = async () => ({ id: 7, username: "alice", time_offset: 8 });
  p.saveActivity = async () => {};
  p.timeline = { ...T,
    syncTimeline: (a, c, options) => T.syncTimeline(a, c, { ...options, delay: async () => {} }),
    TimelineClient: class {
      constructor(username, uid) { this.uid = uid; }
      async page() { started(); await gate; return [{ id: 20, createdAt: 1700000000, cat: 3 }]; }
    }
  };
  const run = p.refreshActivity();
  await startedPromise;
  await p.pauseActivity();
  release(); await run;
  assert.equal(p.activityAccount().paused, true);
  assert.equal(p.activityAccount().job.until, null);
  assert.equal(Object.keys(p.activityAccount().events).length, 0);
  assert.equal(p.activityRunning, false);
  assert.equal(p.activityRun, null);
  assert.equal(h.notices.at(-1), "已暂停时光机自动刷新，检查点已保留");
  let identityCalls = 0;
  h.client.verifyIdentity = async () => { identityCalls++; };
  await p.refreshActivity({ quiet: true });
  assert.equal(identityCalls, 0);
});

test("账号校验尚未完成时暂停，也会阻止后续自动启动", async () => {
  const h = await harness(), p = h.plugin;
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  h.client.verifyIdentity = async () => { calls++; await gate; return { id: 7, username: "alice", time_offset: 8 }; };
  p.saveActivity = async () => {};
  const running = p.refreshActivity();
  await p.pauseActivity();
  release(); await running;
  assert.equal(p.activityAccount(), null);
  assert.equal(p.activityCache.pausedUsers.alice, true);
  await p.refreshActivity({ quiet: true });
  assert.equal(calls, 1);
});

test("活动失败通过临时通知反馈，安静重试保留错误供设置查看", async () => {
  const h = await harness(), p = h.plugin;
  h.client.verifyIdentity = async () => { throw new core.LibraryError("模拟连接超时，检查点已保留"); };
  await p.refreshActivity();
  assert.equal(h.notices.at(-1), p.activityError);
  assert.match(p.activityError, /检查点/);
  assert.equal(p.activityRunning, false);
  assert.equal(p.activityRun, null);
  const count = h.notices.length;
  await p.refreshActivity({ quiet: true });
  assert.equal(h.notices.length, count);
  assert.match(p.activityError, /检查点/);
});

test("旧缓存自动补全一次历史详情，完成后恢复按最大 ID 增量", async () => {
  const h = await harness(), p = h.plugin, T = p.timeline, cursors = [];
  const account = T.newAccount({ id: 7, username: "alice" }); account.complete = true;
  account.events[10] = { id: 10, createdAt: 1700000000, cat: 4 };
  account.job = { until: 10, stopAt: 0, seen: {}, pages: 2 };
  p.activityCache = { version: 1, accounts: { 7: account }, bindings: { alice: "7" } };
  h.client.verifyIdentity = async () => ({ id: 7, username: "alice", time_offset: 8 });
  p.saveActivity = async () => {};
  p.timeline = { ...T,
    syncTimeline: (a, c, options) => T.syncTimeline(a, c, { ...options, delay: async () => {} }),
    TimelineClient: class {
      constructor(username, uid) { this.uid = uid; }
      async page(until) {
        cursors.push(until);
        return until ? [] : [{ id: 10, uid: 7, createdAt: 1700000000, cat: 4, type: 2, memo: { progress: { single: {
          subject: { id: 42, nameCN: "作品", type: 2 }, episode: { id: 99, subjectID: 42, sort: 14, type: 0, nameCN: "章节标题" }
        } } } }];
      }
    }
  };
  await p.refreshActivity({ quiet: true });
  assert.deepEqual(cursors, [null, 10, null]);
  assert.equal(account.detailsVersion, T.DETAILS_VERSION);
  assert.equal(account.events[10].detail.episode.sort, 14);
  cursors.length = 0;
  await p.refreshActivity({ quiet: true });
  assert.deepEqual(cursors, [null]);
  assert.equal(Object.keys(account.events).length, 1);
  assert.equal(h.writes.length, 0);
});


test("下载目录用的 Bangumi 中文名：收藏有中文名直接用，否则读公开资料，中文名为空时不回退原名", async () => {
  const h = await harness();
  await h.plugin.syncAll(true);
  assert.equal(await h.plugin.bangumiChineseName(42), "示例作品");
  const requests = [];
  h.plugin.subjectInfo = { load: async () => {}, cached: () => null, fetch: async id => { requests.push(id); return { name_cn: "" }; } };
  h.plugin.client = () => ({});
  assert.equal(await h.plugin.bangumiChineseName(7), "");
  h.plugin.subjectInfo.cached = () => ({ name_cn: "公开中文名" });
  assert.equal(await h.plugin.bangumiChineseName(8), "公开中文名");
  const note = (await h.plugin.notes())[0];
  await h.plugin.updateEntry(note, fm => { fm.title = fm.original_title; });
  assert.equal(await h.plugin.bangumiChineseName(42), "公开中文名");
  assert.deepEqual(requests, [7]);
});
