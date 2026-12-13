"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { LibraryError } = require("./core");
const sha = text => createHash("sha256").update(text).digest("hex");
const FOLDERS = ["Anime", "Books", "Music", "Games", "Real"];
const LEGACY = /^(Anime|Books|Music|Games|Real)\/[^/\\]+\.md$/;

function inside(root, relative) {
  const full = path.resolve(root, relative), diff = path.relative(root, full);
  if (!diff || diff.startsWith("..") || path.isAbsolute(diff)) throw new LibraryError("迁移路径超出当前库");
  return full;
}
async function ordinary(file, directory = false) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) throw new LibraryError("迁移路径含链接或不是普通文件，已停止");
}
function meaningfulBody(body) {
  return !!body.replace(/^\s*#{1,6} .*$/gm, "").replace(/^.*\[打开 Bangumi\].*$/gm, "").trim();
}

async function migrate(plugin, legacy) {
  const root = plugin.app.vault.adapter.getBasePath();
  if (!legacy.length) { await plugin.library.replace([]); return; }
  const backupRelative = `${plugin.manifest.dir}/backups/notes-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
  const backups = inside(root, plugin.manifest.dir + "/backups");
  await fs.mkdir(backups, { recursive: true }); await ordinary(backups, true);
  const backup = inside(root, backupRelative);
  await fs.mkdir(backup, { recursive: true }); await ordinary(backup, true);
  const sources = [], entries = [];
  for (const item of legacy) {
    const source = inside(root, item.path);
    if (!LEGACY.test(item.path)) throw new LibraryError("条目不在旧媒体目录内或位于子目录，迁移已停止");
    await ordinary(inside(root, item.path.split("/")[0]), true); await ordinary(source);
    if (await fs.readFile(source, "utf8") !== item.raw) throw new LibraryError("旧笔记在迁移期间变化，请重试");
    const destination = inside(backup, item.path);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, item.raw, { flag: "wx" });
    if (sha(await fs.readFile(destination, "utf8")) !== sha(item.raw)) throw new LibraryError("备份核对失败，原笔记保留");
    sources.push({ path: item.path, sha256: sha(item.raw) });
    const entry = { fm: item.fm, notePath: null };
    if (meaningfulBody(item.body)) {
      entry.legacyNote = { source: item.path, markdown: item.body };
    }
    entries.push(entry);
  }
  for (const name of ["全媒体库.base", "动画库.base"]) {
    const source = inside(root, name);
    try {
      await ordinary(source); const text = await fs.readFile(source, "utf8");
      await fs.writeFile(inside(backup, name), text, { flag: "wx" }); sources.push({ path: name, sha256: sha(text) });
    } catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  const config = path.join(root, plugin.manifest.dir, "data.json");
  try { await ordinary(config); await fs.copyFile(config, path.join(backup, "plugin-data.json"), require("node:fs").constants.COPYFILE_EXCL); }
  catch (e) { if (e.code !== "ENOENT") throw e; }
  await fs.writeFile(path.join(backup, "manifest.json"), JSON.stringify({ version: 1, entries: entries.length, sources }, null, 2), { flag: "wx" });
  await plugin.library.replace(entries, { backup: backupRelative, complete: false });
  // Confirm durable JSON before removing any source. Resume cleanup after an interrupted migration.
  const disk = JSON.parse(await fs.readFile(plugin.library.file, "utf8"));
  if (JSON.stringify(disk.entries) !== JSON.stringify(entries)) throw new LibraryError("集中数据核对失败，旧笔记保留");
  await finish(plugin);
}

async function finish(plugin) {
  const migration = plugin.library.data.migration;
  if (!migration || migration.complete) return;
  const root = plugin.app.vault.adapter.getBasePath(), backup = inside(root, migration.backup);
  if (!path.relative(path.join(root, plugin.manifest.dir, "backups"), backup).startsWith("notes-")) throw new LibraryError("迁移备份路径不正确");
  await ordinary(backup, true);
  await ordinary(path.join(root, plugin.manifest.dir, "backups"), true);
  const manifest = JSON.parse(await fs.readFile(path.join(backup, "manifest.json"), "utf8"));
  // Check the complete set first, so a modified source stops deletion of all remaining files.
  for (const item of manifest.sources) {
    if (!LEGACY.test(item.path) && !["全媒体库.base", "动画库.base"].includes(item.path)) throw new LibraryError("迁移清单含未知路径");
    await ordinary(path.dirname(inside(backup, item.path)), true);
    await ordinary(inside(backup, item.path));
    if (sha(await fs.readFile(inside(backup, item.path), "utf8")) !== item.sha256) throw new LibraryError("迁移备份已变化，停止清理");
    try {
      if (LEGACY.test(item.path)) await ordinary(inside(root, item.path.split("/")[0]), true);
      await ordinary(inside(root, item.path));
      if (sha(await fs.readFile(inside(root, item.path), "utf8")) !== item.sha256) throw new LibraryError("旧笔记已有新修改，停止清理；备份和集中数据均保留");
    } catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  for (const item of manifest.sources) await fs.unlink(inside(root, item.path)).catch(e => { if (e.code !== "ENOENT") throw e; });
  for (const folder of FOLDERS) {
    const dir = inside(root, folder);
    try { await ordinary(dir, true); await fs.rmdir(dir); } catch (e) { if (!["ENOENT", "ENOTEMPTY"].includes(e.code)) throw e; }
  }
  await plugin.library.mutate(data => { data.migration.complete = true; });
}

module.exports = { migrate, finish, meaningfulBody };
