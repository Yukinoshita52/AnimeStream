"use strict";
// 把源码仓库中受 Git 管理的文件安装到某个库的插件目录。
// 用法：node scripts/install-to-vault.js <库目录> [--prune]
//
// - 复制的是工作区中受 Git 管理的文件（含未提交的修改），不触碰 data.json、缓存、日志和备份。
// - 每个文件先写入同目录的临时文件再重命名替换，不会顺着硬链接写进别处。
// - --prune 只删除插件根目录、tests/、scripts/ 这三层里仓库已不包含的普通 .js 文件，不递归、不删除文档。
// - 写入前先做完全部检查：路径上出现软链接 / junction、插件目录本身是 Git 仓库、库位于源码仓库内、
//   路径上出现嵌套 Git 仓库、目标是其他插件、源目录不是完整的 AnimeStream 仓库、
//   源文件不是普通文件（子模块、软链接）时整体拒绝，不写入任何文件。

const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const RUNTIME_FILES = ["data.json", "activity-cache.json", "archive-state.json"];
const RUNTIME_DIRS = ["cache", "logs", "backups", "test-artifacts"];
const PRUNE_DIRS = ["", "tests", "scripts"];
const PLUGIN_ID = "media-library";
const key = name => name.normalize("NFC").toLowerCase();

function fail(message) {
  console.error(message);
  process.exit(2);
}

function lstat(file) {
  try { return fs.lstatSync(file); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

const inside = (child, parent) => key(child) === key(parent) || key(child).startsWith(key(parent) + path.sep);

function isRuntime(file) {
  const first = key(file.split("/")[0]);
  return RUNTIME_FILES.some(name => key(name) === key(file)) || RUNTIME_DIRS.some(dir => key(dir) === first);
}

function git(repo, ...args) {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[name];
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] });
}

function manifestId(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")).id; } catch { return null; }
}

// 只接受完整的源码仓库：防止空索引或部分跟踪的清单让 --prune 把目标当成全部过时。
function sourceFiles(repo) {
  let top;
  try { top = fs.realpathSync.native(git(repo, "rev-parse", "--show-toplevel").trim()); }
  catch { fail(`${repo} 不是 Git 工作树，已停止，未写入任何文件`); }
  if (key(top) !== key(repo)) fail(`脚本不在源码仓库根目录下运行（工作树根目录是 ${top}），已停止，未写入任何文件`);
  const files = git(repo, "ls-files", "-z").split("\0").filter(Boolean);
  if (!files.includes("main.js") || !files.includes("manifest.json") || manifestId(path.join(repo, "manifest.json")) !== PLUGIN_ID) {
    fail(`${repo} 不是完整的 AnimeStream 源码仓库，已停止，未写入任何文件`);
  }
  const odd = files.filter(file => /[^\x00-\x7f]/.test(file.split("/")[0]));
  if (odd.length) fail(`根目录下有非 ASCII 路径，可能绕过运行数据保护，已停止，未写入任何文件：${odd.join(", ")}`);
  return files;
}

function checkTargetPath(target, file) {
  let current = target;
  const parts = file.split("/");
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    const stat = lstat(current);
    if (!stat) return;
    if (stat.isSymbolicLink()) fail(`${current} 是软链接或 junction，已停止，未写入任何文件`);
    const last = i === parts.length - 1;
    if (!last && !stat.isDirectory()) fail(`${current} 应为目录，已停止，未写入任何文件`);
    if (!last && lstat(path.join(current, ".git"))) fail(`${current} 是一个 Git 仓库，已停止，未写入任何文件`);
    if (last && !stat.isFile()) fail(`${current} 不是普通文件，已停止，未写入任何文件`);
  }
}

function writeReplacing(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const temporary = path.join(path.dirname(to), `.${path.basename(to)}.${crypto.randomUUID()}.tmp`);
  try {
    fs.copyFileSync(from, temporary, fs.constants.COPYFILE_EXCL);
    fs.renameSync(temporary, to);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function main() {
  const [vault, ...flags] = process.argv.slice(2);
  const prune = flags.includes("--prune");
  if (!vault) fail("用法：node scripts/install-to-vault.js <库目录> [--prune]");
  const vaultRoot = path.resolve(vault);
  if (!fs.existsSync(path.join(vaultRoot, ".obsidian"))) fail(`不是 Obsidian 库（缺少 .obsidian）：${vaultRoot}`);
  const repo = fs.realpathSync.native(path.resolve(__dirname, ".."));
  const realVault = fs.realpathSync.native(vaultRoot);
  if (inside(realVault, repo)) fail(`库位于源码仓库内（${realVault}），已停止`);

  const plugins = path.join(vaultRoot, ".obsidian", "plugins");
  const target = path.join(plugins, "media-library");
  for (const folder of [path.join(vaultRoot, ".obsidian"), plugins, target]) {
    if (lstat(folder)?.isSymbolicLink()) fail(`${folder} 是软链接或 junction，已停止，未写入任何文件`);
  }
  if (lstat(target)) {
    if (lstat(path.join(target, ".git"))) fail(`插件目录本身是一个 Git 仓库（${target}），已停止，未写入任何文件`);
    if (inside(repo, fs.realpathSync.native(target))) fail(`源码仓库位于插件目录内（${target}），已停止`);
    const installed = path.join(target, "manifest.json");
    if (lstat(installed) && manifestId(installed) !== PLUGIN_ID) fail(`插件目录里是其他插件（${installed}），已停止，未写入任何文件`);
    for (const dir of PRUNE_DIRS.filter(Boolean)) {
      if (lstat(path.join(target, dir, ".git"))) fail(`${path.join(target, dir)} 是一个 Git 仓库，已停止，未写入任何文件`);
    }
  }

  const files = sourceFiles(repo).filter(file => !isRuntime(file));
  const bad = files.filter(file => !lstat(path.join(repo, file))?.isFile());
  if (bad.length) fail(`以下受管路径在工作区中缺失或不是普通文件（子模块、软链接），已停止，未写入任何文件：${bad.join(", ")}`);
  for (const file of files) checkTargetPath(target, file);

  fs.mkdirSync(target, { recursive: true });
  const written = new Set();
  for (const file of files) {
    const to = path.join(target, file);
    writeReplacing(path.join(repo, file), to);
    const stat = fs.statSync(to);
    written.add(`${stat.dev}:${stat.ino}`);
  }

  const tracked = new Set(files.map(key));
  const stale = [];
  for (const dir of PRUNE_DIRS) {
    const folder = dir ? path.join(target, dir) : target;
    if (!lstat(folder)?.isDirectory()) continue;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
      const relative = dir ? `${dir}/${entry.name}` : entry.name;
      if (tracked.has(key(relative))) continue;
      const stat = fs.statSync(path.join(folder, entry.name));
      if (written.has(`${stat.dev}:${stat.ino}`)) continue;
      stale.push(relative);
    }
  }
  if (prune) for (const file of stale) fs.unlinkSync(path.join(target, file));

  const version = JSON.parse(fs.readFileSync(path.join(target, "manifest.json"), "utf8")).version;
  console.log(`已安装 ${files.length} 个文件到 ${target}（版本 ${version}）`);
  if (stale.length) console.log(`${prune ? "已删除" : "仓库已不包含（加 --prune 删除）"}：${stale.join(", ")}`);
  console.log("在 Obsidian 中重载插件生效：obsidian vault=<库名> plugin:reload id=media-library");
}

main();
