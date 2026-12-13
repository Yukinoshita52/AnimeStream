"use strict";

const fs = require("node:fs/promises"), path = require("node:path");
const { createHash } = require("node:crypto");
const { LibraryError } = require("./core");
const { AtomicJsonFile, validate: validateLibrary } = require("./library-store");
const { validate: validateHistory } = require("./history-store");
const OLD = "MediaLibrary", NAME = "AnimeStream";
const hash = text => createHash("sha256").update(text).digest("hex");
const fail = text => { throw new LibraryError(text); };
const stopped = state => /^(stopped|paused)/i.test(state);

function rebase(value, from, to) {
  if (typeof value !== "string") return value;
  const api = /^[a-z]:[\\/]|^\\\\/i.test(from) ? path.win32 : path.posix;
  if (api.isAbsolute(value)) {
    const relative = api.relative(from, value);
    if (!relative || relative !== ".." && !relative.startsWith(".." + api.sep) && !api.isAbsolute(relative)) return api.join(to, relative);
    return value;
  }
  if (/^MediaLibrary(?:[\\/]|$)/.test(value)) return value.replace(/^MediaLibrary/, NAME);
  if (/^file:\/\//i.test(value)) {
    try { const url = new URL(value), prefix = /^[a-z]:/i.test(from) ? "/" : "", file = decodeURIComponent(url.pathname).slice(prefix.length), next = rebase(file, from, to);
      if (next !== file) { url.pathname = prefix + next.replace(/\\/g, "/"); return url.href; }
    } catch {}
  }
  return value;
}
function downloadsPaths(data, from, to) {
  for (const work of Object.values(data.works || {})) {
    work.rules.folder = rebase(work.rules.folder, from, to);
    for (const override of Object.values(work.rules.overrides || {})) if (override.folder) override.folder = rebase(override.folder, from, to);
  }
  for (const entry of Object.values(data.ledger || {})) {
    for (const key of ["folder", "actualFolder"]) if (entry[key]) entry[key] = rebase(entry[key], from, to);
    if (entry.targets) entry.targets = entry.targets.map(p => rebase(p, from, to));
    for (const file of entry.proof || []) file.path = rebase(file.path, from, to);
  }
  return data;
}
function libraryPaths(data, from, to) {
  for (const entry of data.entries) {
    for (const key of ["download_folder", "cover", "cover_path", "local_cover", "local_path"]) if (entry.fm[key]) entry.fm[key] = rebase(entry.fm[key], from, to);
    if (entry.notePath) entry.notePath = rebase(entry.notePath, from, to);
  }
  return data;
}
async function stat(file) { try { return await fs.lstat(file); } catch (e) { if (e.code === "ENOENT") return null; throw e; } }
async function directory(file) { const s = await stat(file); if (s && (!s.isDirectory() || s.isSymbolicLink())) fail("数据目录不是普通目录，已停止迁移"); return s; }
async function inventory(root) {
  const files = [];
  async function walk(folder) {
    for (const item of await fs.readdir(folder, { withFileTypes: true })) {
      const file = path.join(folder, item.name), s = await fs.lstat(file);
      if (s.isSymbolicLink() || !s.isDirectory() && !s.isFile()) fail("数据目录包含链接或特殊文件，已停止迁移");
      if (s.isDirectory()) await walk(file);
      else files.push({ name: path.relative(root, file), size: s.size, mtimeMs: s.mtimeMs, ino: s.ino });
    }
  }
  await walk(root); return files;
}
async function moveRemaining(from, to) {
  // Both roots were resolved and validated; each move stays beneath these roots.
  for (const item of await fs.readdir(from, { withFileTypes: true })) {
    const source = path.join(from, item.name), target = path.join(to, item.name), s = await fs.lstat(source), other = await stat(target);
    if (s.isSymbolicLink() || other?.isSymbolicLink()) fail("迁移路径包含链接，已保留文件");
    if (s.isDirectory()) {
      if (other && !other.isDirectory()) fail("迁移目标有同名文件，未覆盖");
      if (!other) await fs.mkdir(target);
      await moveRemaining(source, target);
    } else {
      if (!s.isFile() || other) fail("迁移目标有同名内容，未覆盖");
      await fs.rename(source, target);
    }
  }
  await fs.rmdir(from); // Empty only, never recursively delete data.
}

async function migrate(plugin, { client, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), timeout = 120000, onProgress = () => {} } = {}) {
  const root = path.resolve(plugin.app.vault.adapter.getBasePath()), from = path.join(root, OLD), to = path.join(root, NAME);
  if (path.dirname(from) !== root || path.dirname(to) !== root || from === to) fail("迁移根目录校验失败");
  const pluginDir = path.resolve(root, plugin.manifest.dir), relative = path.relative(root, pluginDir);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) fail("插件目录超出当前库");
  const backup = path.join(pluginDir, "backups", "data-root-migration"), journalFile = new AtomicJsonFile(path.join(backup, "receipt.json"));
  for (const folder of [root, ...relative.split(path.sep).map((_, i, parts) => path.join(root, ...parts.slice(0, i + 1))), path.join(pluginDir, "backups"), backup]) await directory(folder);
  let journalRaw = await journalFile.read(), receipt = journalRaw && JSON.parse(journalRaw);
  if (receipt && (receipt.version !== 1 || receipt.from !== from || receipt.to !== to || !Array.isArray(receipt.tasks) || receipt.tasks.some(t => !/^[a-f0-9]{40,64}$/i.test(t.hash) || rebase(t.from, from, to) === t.from || t.to !== rebase(t.from, from, to)))) fail("目录迁移检查点不匹配，已停止");
  const oldExists = await directory(from), newExists = await directory(to);
  if (!oldExists && (!receipt || receipt.complete)) return { migrated: false };
  if (oldExists && newExists && !receipt) fail("MediaLibrary与AnimeStream同时存在，已保留两侧，请先核对");
  if (receipt?.complete) fail("旧目录在迁移后重新出现，已停止自动合并");
  await directory(path.dirname(pluginDir)); await directory(pluginDir);
  await fs.mkdir(path.join(pluginDir, "backups"), { recursive: true }); await directory(path.join(pluginDir, "backups"));
  await fs.mkdir(backup, { recursive: true }); await directory(backup);
  async function save() { const next = JSON.stringify(receipt, null, 2) + "\n"; await journalFile.write(next, journalRaw); journalRaw = next; }
  const configPath = path.join(pluginDir, "data.json");
  async function readJson(file) { const io = new AtomicJsonFile(file), raw = await io.read(); return { io, raw, data: raw === null ? null : JSON.parse(raw) }; }
  async function keepBackup(name, raw) { const io = new AtomicJsonFile(path.join(backup, name)), existing = await io.read(); if (existing !== null && existing !== raw) fail("迁移备份与原文件不一致，已停止"); if (existing === null) await fs.writeFile(io.file, raw, { flag: "wx" }); }
  async function waitFor(check) {
    const deadline = Date.now() + timeout;
    do { if (await check()) return; await sleep(250); } while (Date.now() < deadline);
    fail("等待qBittorrent移动完成超时，任务保持暂停；重载后会从检查点继续");
  }
  if (!receipt) {
    await inventory(from); // Reject nested links before pausing any client task.
    const initial = {};
    for (const name of ["library.json", "history-edits.json", "downloads.json"]) {
      const f = await readJson(path.join(from, name));
      if (f.raw !== null) {
        if (name === "library.json") validateLibrary(f.data);
        if (name === "history-edits.json") validateHistory(f.data);
        await keepBackup(name, f.raw); initial[name] = hash(f.raw);
      }
    }
    const config = await readJson(configPath); if (config.raw !== null) await keepBackup("data.json", config.raw);
    receipt = { version: 1, from, to, createdAt: new Date().toISOString(), phase: "prepared", tasks: [], initial, configHash: config.raw && hash(config.raw) };
    const downloads = await readJson(path.join(from, "downloads.json")), owned = Object.values(downloads.data?.ledger || {}).some(r => r.owned);
    if (!client && plugin.settings.qbitUrl) client = plugin.qbitClient();
    if (owned && !client) fail("目录含qBittorrent资源，请先恢复客户端连接再重载，原目录已保留");
    if (client) {
      await client.login();
      receipt.tasks = (await client.json("torrents/info")).filter(t => rebase(t.save_path, from, to) !== t.save_path).map(t => {
        if (!/^[a-f0-9]{40,64}$/i.test(t.hash) || t.auto_tmm) fail("迁移任务的标识或自动管理设置需先核对，原路径未改");
        return { hash: t.hash, from: t.save_path, to: rebase(t.save_path, from, to), resume: !stopped(t.state), forced: !!t.force_start, progress: t.progress,
          ratio: t.ratio_limit, time: t.seeding_time_limit, inactive: t.inactive_seeding_time_limit, action: t.share_limit_action };
      });
    }
    receipt.hasClient = !!client; await save();
  }
  if (receipt.hasClient) { client ||= plugin.qbitClient(); await client.login(); }
  async function finish() {
  if (receipt.tasks.length) {
    const current = await client.json("torrents/info");
    for (const item of receipt.tasks) {
      const task = current.find(t => t.hash === item.hash);
      if (!task || task.save_path !== item.to || task.ratio_limit !== item.ratio || task.seeding_time_limit !== item.time || task.inactive_seeding_time_limit !== item.inactive || task.share_limit_action !== item.action) fail("任务路径或做种策略核对失败，任务保持暂停");
    }
    const resume = receipt.tasks.filter(t => t.resume && stopped(current.find(c => c.hash === t.hash).state));
    if (resume.length) await client.request("torrents/start", { hashes: resume.map(t => t.hash).join("|") });
    const forced = receipt.tasks.filter(t => t.resume && t.forced && !current.find(c => c.hash === t.hash).force_start); if (forced.length) await client.request("torrents/setForceStart", { hashes: forced.map(t => t.hash).join("|"), value: "true" });
    await waitFor(async () => { const tasks = await client.json("torrents/info"); return receipt.tasks.every(r => tasks.some(t => t.hash === r.hash && stopped(t.state) === !r.resume)); });
  }
  receipt.phase = "completed"; receipt.complete = true; receipt.completedAt = new Date().toISOString(); await save();
  return { migrated: true, files: receipt.files.length, tasks: receipt.tasks.length, from, to };
  }
  if (receipt.phase === "resuming") return finish();
  if (receipt.tasks.length) {
    const tasks = await client.json("torrents/info");
    if (tasks.some(t => rebase(t.save_path, from, to) !== t.save_path && !receipt.tasks.some(r => r.hash === t.hash))) fail("迁移期间出现新任务，已停止移动");
    for (const item of receipt.tasks) {
      const current = tasks.find(t => t.hash === item.hash);
      if (!current || ![item.from, item.to].some(p => rebase(current.save_path, from, to) === rebase(p, from, to))) fail("迁移期间任务路径发生变化，已停止");
    }
    const active = tasks.filter(t => receipt.tasks.some(r => r.hash === t.hash) && !stopped(t.state));
    if (active.length) await client.request("torrents/stop", { hashes: active.map(t => t.hash).join("|") });
    await waitFor(async () => { const tasks = await client.json("torrents/info"); return receipt.tasks.every(r => tasks.some(t => t.hash === r.hash && stopped(t.state))); });
  }
  if (!receipt.files) { receipt.files = await inventory(from); receipt.phase = "stopped"; await save(); }
  if (!await directory(to)) await fs.mkdir(to);
  onProgress("更新qBittorrent资源位置");
  if (receipt.tasks.length) {
    const tasks = await client.json("torrents/info"), groups = new Map();
    for (const item of receipt.tasks.filter(r => tasks.find(t => t.hash === r.hash)?.save_path !== r.to)) { const group = groups.get(item.to) || []; group.push(item.hash); groups.set(item.to, group); }
    for (const [location, hashes] of groups) await client.request("torrents/setLocation", { hashes: hashes.join("|"), location });
    await waitFor(async () => { const tasks = await client.json("torrents/info"); return receipt.tasks.every(r => tasks.some(t => t.hash === r.hash && t.save_path === r.to && !/moving|checking/i.test(t.state))); });
  }
  onProgress("迁移收藏、封面和剩余文件");
  if (await directory(from)) await moveRemaining(from, to);
  for (const item of receipt.files) {
    const target = path.resolve(to, item.name), inside = path.relative(to, target);
    if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) fail("迁移清单含越界路径");
    const s = await stat(target);
    if (!s?.isFile() || s.isSymbolicLink()) fail("迁移文件核对失败，已保留检查点");
    if (receipt.initial[item.name]) {
      const original = await fs.readFile(path.join(backup, item.name), "utf8"), current = await fs.readFile(target, "utf8"), data = JSON.parse(original);
      if (hash(original) !== receipt.initial[item.name]) fail("迁移备份摘要不匹配");
      if (item.name === "downloads.json") downloadsPaths(data, from, to);
      if (item.name === "library.json") libraryPaths(data, from, to);
      if (current !== original && current !== JSON.stringify(data, null, 2) + "\n") fail("迁移期间数据被外部修改，已保留两侧");
    } else if (s.size !== item.size || Math.abs(s.mtimeMs - item.mtimeMs) > 1) fail("迁移文件核对失败，已保留检查点");
  }
  receipt.phase = "relocated"; await save();
  for (const name of ["downloads.json", "library.json"]) {
    const file = await readJson(path.join(to, name)); if (file.raw === null) continue;
    const change = name === "downloads.json" ? downloadsPaths : libraryPaths;
    change(file.data, from, to); const text = JSON.stringify(file.data, null, 2) + "\n";
    if (text !== file.raw) await file.io.write(text, file.raw);
  }
  const config = await readJson(configPath);
  if (config.data) { config.data.settings ||= {}; config.data.settings.downloadRoot = rebase(config.data.settings.downloadRoot, from, to); if (config.data.settings.resourceFolder) config.data.settings.resourceFolder = rebase(config.data.settings.resourceFolder, from, to); config.data.qbitCheck = null; await config.io.write(JSON.stringify(config.data, null, 2) + "\n", config.raw); }
  plugin.settings.downloadRoot = rebase(plugin.settings.downloadRoot, from, to);
  if (plugin.settings.resourceFolder) plugin.settings.resourceFolder = rebase(plugin.settings.resourceFolder, from, to);
  if (plugin.state) plugin.state.qbitCheck = null;
  if (client) {
    const rules = await client.json("rss/rules");
    for (const [name, rule] of Object.entries(rules)) {
      const copy = JSON.parse(JSON.stringify(rule));
      if (copy.savePath) copy.savePath = rebase(copy.savePath, from, to);
      if (copy.torrentParams?.save_path) copy.torrentParams.save_path = rebase(copy.torrentParams.save_path, from, to);
      if (JSON.stringify(copy) !== JSON.stringify(rule)) await client.request("rss/setRule", { ruleName: name, ruleDef: JSON.stringify(copy) });
    }
    const preferences = await client.json("app/preferences"), patch = {};
    for (const key of ["save_path", "temp_path"]) { const next = rebase(preferences[key], from, to); if (next !== preferences[key]) patch[key] = next; }
    if (Object.keys(patch).length) await client.request("app/setPreferences", { json: JSON.stringify(patch) });
  }
  receipt.phase = "patched"; await save();
  receipt.phase = "resuming"; await save();
  return finish();
}
module.exports = { OLD, NAME, rebase, downloadsPaths, libraryPaths, migrate, inventory };
