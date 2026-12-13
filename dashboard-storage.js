"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { LibraryError } = require("./core");
const { AtomicJsonFile, validate } = require("./library-store");
const hash = text => createHash("sha256").update(text).digest("hex");

function inside(root, name) {
  const target = path.resolve(root, name), relative = path.relative(root, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new LibraryError("数据路径超出当前库");
  return target;
}
async function ordinary(file, directory = false) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) throw new LibraryError("数据路径不是普通文件或目录，已停止迁移");
}
async function read(root, name) {
  const file = inside(root, name);
  try { await ordinary(file); return await fs.readFile(file, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
}
async function backup(root, pluginDir, label, files) {
  const parent = inside(root, pluginDir + "/backups");
  await fs.mkdir(parent, { recursive: true }); await ordinary(parent, true);
  const relative = `${pluginDir}/backups/${label}-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
  const folder = inside(root, relative); await fs.mkdir(folder);
  const sources = [];
  for (const [name, text] of files) {
    const target = inside(folder, name); await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, text, { flag: "wx" });
    if (hash(await fs.readFile(target, "utf8")) !== hash(text)) throw new LibraryError("备份核对失败，原文件已保留");
    sources.push({ path: name, sha256: hash(text) });
  }
  await fs.writeFile(path.join(folder, "manifest.json"), JSON.stringify({ version: 1, sources }, null, 2), { flag: "wx" });
  return { backup: relative, sources };
}

async function relocate(root, pluginDir) {
  const folder = inside(root, "AnimeStream");
  try { await fs.mkdir(folder); } catch (e) { if (e.code !== "EEXIST") throw e; }
  await ordinary(folder, true);
  const source = await read(root, "媒体库数据.json"), target = new AtomicJsonFile(inside(root, "AnimeStream/library.json"));
  if (source !== null) {
    try { validate(JSON.parse(source)); } catch { throw new LibraryError("原媒体库数据无法解析，已停止移动"); }
    const existing = await target.read();
    if (existing !== null && existing !== source) throw new LibraryError("发现两份不同的媒体库数据，已保留两侧文件，请先核对");
    await backup(root, pluginDir, "data-folder", [["媒体库数据.json", source]]);
    if (existing === null) await target.write(source, null);
    if (await target.read() !== source || await read(root, "媒体库数据.json") !== source) throw new LibraryError("媒体库数据已变化，停止清理原文件");
    await fs.unlink(inside(root, "媒体库数据.json"));
  }
  // Reuse the existing images. Both resolved paths remain in this vault; no recursive move or delete.
  const oldCovers = inside(root, pluginDir + "/cache/covers"), newCovers = inside(root, "AnimeStream/Covers");
  try {
    await ordinary(inside(root, pluginDir + "/cache"), true); await ordinary(oldCovers, true);
    try { await ordinary(newCovers, true); }
    catch (e) { if (e.code !== "ENOENT") throw e; await fs.rename(oldCovers, newCovers); }
  } catch (e) { if (e.code !== "ENOENT") throw e; }
}

function resourceOnly(raw) {
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const index = body.search(/^## 本地资源\s*$/m);
  if (index < 0) return false;
  const before = body.slice(0, index).replace(/^\s*#{1,6} .*$/gm, "").replace(/^.*\[打开 Bangumi\].*$/gm, "").trim();
  return !before && !!body.slice(index).replace(/^## 本地资源\s*$/m, "").trim();
}

async function retire(plugin) {
  const root = plugin.app.vault.adapter.getBasePath(), library = plugin.library;
  if (library.data.dashboardLayout?.version === 1) { await finish(plugin); return; }
  const files = [], resourceNotes = [];
  for (const name of ["媒体库.md", "使用指南.md"]) {
    const text = await read(root, name); if (text !== null) files.push([name, text]);
  }
  const base = await read(root, "未命名.base");
  if (base !== null && base.replace(/\r/g, "").trim() === "views:\n  - type: table\n    name: 视图") files.push(["未命名.base", base]);
  for (const entry of library.list()) if (entry.notePath && /^感想\/[^/\\]+\.md$/.test(entry.notePath)) {
    try { await ordinary(inside(root, "感想"), true); } catch (e) { if (e.code === "ENOENT") continue; throw e; }
    const text = await read(root, entry.notePath);
    if (text !== null && resourceOnly(text)) { files.push([entry.notePath, text]); resourceNotes.push({ id: entry.fm.bgm_id, path: entry.notePath, text }); }
  }
  if (!files.length) { await library.mutate(data => { data.dashboardLayout = { version: 1, complete: true }; }); return; }
  const saved = await backup(root, plugin.manifest.dir, "dashboard", files);
  await library.mutate(data => {
    for (const note of resourceNotes) {
      const entry = data.entries.find(entry => entry.fm.bgm_id === note.id);
      entry.legacyResources = { source: note.path, markdown: note.text }; entry.notePath = null;
    }
    data.dashboardLayout = { version: 1, ...saved, complete: false };
  });
  await finish(plugin);
}

async function finish(plugin) {
  const info = plugin.library.data.dashboardLayout;
  if (!info || info.complete) return;
  const root = plugin.app.vault.adapter.getBasePath(), backupRoot = inside(root, info.backup);
  const relative = path.relative(inside(root, plugin.manifest.dir + "/backups"), backupRoot);
  if (!relative.startsWith("dashboard-") || relative.includes(path.sep)) throw new LibraryError("看板备份路径不正确");
  await ordinary(inside(root, plugin.manifest.dir + "/backups"), true); await ordinary(backupRoot, true);
  for (const item of info.sources) {
    if (!["媒体库.md", "使用指南.md", "未命名.base"].includes(item.path) && !/^感想\/[^/\\]+\.md$/.test(item.path)) throw new LibraryError("看板清理清单含未知路径");
    if (item.path.startsWith("感想/")) {
      await ordinary(inside(backupRoot, "感想"), true);
      try { await ordinary(inside(root, "感想"), true); } catch (e) { if (e.code !== "ENOENT") throw e; }
    }
    if (hash(await read(backupRoot, item.path) ?? "") !== item.sha256) throw new LibraryError("看板备份已变化，停止清理");
    const original = await read(root, item.path);
    if (original !== null && hash(original) !== item.sha256) throw new LibraryError("原文件已有新编辑，停止清理；备份和集中数据均保留");
  }
  for (const item of info.sources) await fs.unlink(inside(root, item.path)).catch(e => { if (e.code !== "ENOENT") throw e; });
  try { await ordinary(inside(root, "感想"), true); await fs.rmdir(inside(root, "感想")); } catch (e) { if (!["ENOENT", "ENOTEMPTY"].includes(e.code)) throw e; }
  await plugin.library.mutate(data => { data.dashboardLayout.complete = true; });
}

module.exports = { relocate, retire, resourceOnly };
