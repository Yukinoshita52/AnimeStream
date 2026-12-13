"use strict";
// qBittorrent 增强版的版本检查、安装包下载校验与一键升级（第一阶段：Windows 安装版，每次升级都需要用户确认 UAC）。
// 调研与流程依据见 docs/research/qBittorrent增强版自动升级调研.md。
const path = require("node:path");
const fs = require("node:fs/promises");
const { LibraryError } = require("./core");

const REPO = "c0re100/qBittorrent-Enhanced-Edition";
const RELEASES = `https://github.com/${REPO}/releases`;
const LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const MATURE_DAYS = 3, CHECK_EVERY = 24 * 3600000;
const WINDOW = { from: 3, to: 6 }, IDLE_MINUTES = 30, DOWNLOAD_LIMIT = 10 * 1024, UPLOAD_HINT = 200 * 1024;
const BUSY = new Set(["downloading", "metaDL", "forcedMetaDL", "forcedDL", "allocating", "checkingDL", "checkingUP", "checkingResumeData", "moving"]);
const WAITING = new Set(["stalledDL", "queuedDL"]);
const PAUSED = new Set(["pausedDL", "pausedUP", "stoppedDL", "stoppedUP"]);

// "v5.2.4.10"、"release-5.2.4.10" → [5, 2, 4, 10]；不是四段数字时返回 null。
function parseVersion(text) {
  const m = /^(?:release-|v)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(String(text || "").trim());
  return m ? m.slice(1).map(Number) : null;
}
function compare(a, b) {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}
const versionText = v => v.join(".");

// 只认 Windows x64 安装程序；当前是 libtorrent 2.1 构建且同版本提供 LT2.1 包时选它，避免悄悄换掉主版本。
function pickAsset(release, libtorrent = "") {
  const version = parseVersion(release?.tag_name);
  if (!version) return null;
  const list = (Array.isArray(release.assets) ? release.assets : []).filter(a => typeof a?.name === "string");
  const name = lt => `qbittorrent_enhanced_${versionText(version)}_x64${lt ? "_LT2.1" : ""}_setup.exe`;
  // 当前是 libtorrent 2.1 构建而新版没有 LT2.1 包时不选普通包，避免悄悄换掉 libtorrent 主版本。
  const asset = list.find(a => a.name === name(/^2\.1\./.test(String(libtorrent))));
  if (!asset) return null;
  const digest = /^sha256:([a-f0-9]{64})$/.exec(String(asset.digest || ""))?.[1];
  let url;
  try { url = new URL(asset.browser_download_url); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port || !url.pathname.startsWith(`/${REPO}/releases/download/`)) return null;
  if (!digest || !Number.isSafeInteger(asset.size) || asset.size <= 0) return null;
  return { name: asset.name, url: url.href, size: asset.size, sha256: digest };
}
function releaseInfo(release, libtorrent) {
  const version = parseVersion(release?.tag_name);
  if (!version || release.prerelease || release.draft) return null;
  const publishedAt = Date.parse(release.published_at);
  return { version: versionText(version), publishedAt: Number.isFinite(publishedAt) ? new Date(publishedAt).toISOString() : null,
    url: `${RELEASES}/tag/${encodeURIComponent(release.tag_name)}`, asset: pickAsset(release, libtorrent) };
}
function matured(publishedAt, now = Date.now(), days = MATURE_DAYS) {
  const t = Date.parse(publishedAt || "");
  return Number.isFinite(t) && now - t >= days * 86400000;
}
// 升级前的空闲检查：任一条阻止项存在就不能升级；上传速度高只提示，不阻止。
function idleCheck({ torrents = [], transfer = {}, engine = {} } = {}) {
  const blocks = [], notes = [];
  const busy = torrents.filter(t => BUSY.has(t.state));
  if (busy.length) blocks.push(`有 ${busy.length} 个任务正在下载、校验或移动`);
  const waiting = torrents.filter(t => WAITING.has(t.state) && Number(t.progress) < 1);
  if (waiting.length) blocks.push(`有 ${waiting.length} 个未完成的任务在排队或等待连接，随时可能开始下载`);
  if (engine.running) blocks.push("插件正在比对或添加下载");
  const adding = Object.values(engine.ledger || {}).filter(e => ["adding", "configuring"].includes(e?.phase));
  if (adding.length) blocks.push(`有 ${adding.length} 个下载正在添加或配置`);
  if (Number(transfer.dl_info_speed) >= DOWNLOAD_LIMIT) blocks.push("当前仍有下载流量");
  if (Number(transfer.up_info_speed) >= UPLOAD_HINT) notes.push(`当前上传 ${Math.round(transfer.up_info_speed / 1024)} KB/s，升级期间做种会暂停约 1 分钟`);
  return { ok: !blocks.length, blocks, notes };
}
// 提醒只在 UTC+8 的 03:00–06:00 之间。
function inWindow(now = Date.now()) {
  const hour = new Date(now + 8 * 3600000).getUTCHours();
  return hour >= WINDOW.from && hour < WINDOW.to;
}

class QbitUpgrade {
  constructor(plugin, { now = Date.now, platform = process.platform, exec, spawn, sleep = ms => new Promise(r => setTimeout(r, ms)), folder } = {}) {
    Object.assign(this, { plugin, now, platform, sleep, folder });
    this.exec = exec || ((file, args) => new Promise((resolve, reject) => require("node:child_process").execFile(file, args, { windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(String(stdout)))));
    this.spawn = spawn || ((file, args, options) => require("node:child_process").spawn(file, args, options));
    this.busy = ""; this.error = ""; this.idleSince = null; this.remindedOn = "";
  }
  get state() { return this.plugin.state.qbitUpgrade ||= {}; }
  get supported() { return this.platform === "win32"; }
  changed() { this.plugin.notifyQbitSettings?.(); }
  async exclusive(label, work) {
    if (this.busy) throw new LibraryError("升级相关操作正在进行，请稍候");
    this.busy = label; this.error = ""; this.changed();
    try { return await work(); }
    catch (e) {
      this.error = e instanceof LibraryError ? e.message : "操作没有完成，请检查网络和 qBittorrent 后重试";
      this.plugin.logger?.record("qbit.upgrade.failed", { code: e.diagnosticCode || "UPGRADE_FAILED", step: label });
      throw new LibraryError(this.error);
    } finally { this.busy = ""; this.changed(); }
  }
  async current(client) {
    await client.login();
    const version = parseVersion(await client.request("app/version").then(r => typeof r === "string" ? r : r?.text));
    if (!version) throw new LibraryError("当前客户端不是 qBittorrent 增强版，或版本号无法识别");
    const build = await client.json("app/buildInfo").catch(() => ({}));
    return { version: versionText(version), libtorrent: String(build?.libtorrent || "") };
  }
  // 读取当前版本与 GitHub 最新正式版；匿名请求，24 小时内自动检查最多一次。
  check({ auto = false } = {}) {
    if (auto && this.now() - Date.parse(this.state.checkedAt || 0) < CHECK_EVERY) return Promise.resolve(this.state);
    return this.exclusive("check", async () => {
      const local = await this.current(this.plugin.qbitClient());
      const res = await this.plugin.nativeNetwork.request({ url: LATEST, timeout: 20000, maxBytes: 1024 * 1024,
        headers: { Accept: "application/vnd.github+json", "User-Agent": "AnimeStream/1.7.1 (Obsidian Desktop)" } });
      if (res.failure || res.status !== 200) throw new LibraryError(`读取增强版发行页失败${res.status ? `（HTTP ${res.status}）` : ""}，请稍后重试`);
      let release;
      try { release = JSON.parse(res.text); } catch { throw new LibraryError("发行页数据格式异常"); }
      const latest = releaseInfo(release, local.libtorrent);
      if (!latest) throw new LibraryError("发行页没有可用的正式版本");
      Object.assign(this.state, { checkedAt: new Date(this.now()).toISOString(), current: local.version, libtorrent: local.libtorrent, latest });
      if (this.state.downloaded && this.state.downloaded.version !== latest.version) {
        await fs.unlink(this.state.downloaded.file).catch(() => {});
        delete this.state.downloaded;
      }
      await this.plugin.save();
      this.plugin.logger?.record("qbit.upgrade.checked", { code: "CHECKED" });
      return this.state;
    });
  }
  // 当前可做的事：latest（已是最新）、skipped、waiting（未满 3 天）、download（可下载）、ready（已下载可升级）、
  // unsupported（非 Windows）、no-asset（没有与当前构建对应的安装包）。
  status() {
    const { current, latest, skipped, downloaded } = this.state;
    if (!current || !latest) return { kind: "unknown" };
    const a = parseVersion(current), b = parseVersion(latest.version);
    if (!a || !b || compare(a, b) >= 0) return { kind: "latest" };
    if (skipped === latest.version) return { kind: "skipped" };
    if (!this.supported) return { kind: "unsupported" };
    if (!latest.asset) return { kind: "no-asset" };
    if (!matured(latest.publishedAt, this.now())) return { kind: "waiting" };
    return { kind: downloaded?.version === latest.version ? "ready" : "download" };
  }
  async skip() { if (this.state.latest) { this.state.skipped = this.state.latest.version; await this.plugin.save(); this.changed(); } }
  // 下载安装包到插件缓存目录并核对大小与 SHA-256；失败时删除残留文件。
  download() {
    return this.exclusive("download", async () => {
      const asset = this.state.latest?.asset;
      if (!asset || this.status().kind !== "download") throw new LibraryError("当前没有可下载的升级包");
      await fs.mkdir(this.folder, { recursive: true });
      const file = path.join(this.folder, asset.name);
      const res = await this.plugin.nativeNetwork.download({ url: asset.url, file, maxBytes: 96 * 1024 * 1024, timeout: 600000,
        hosts: ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"],
        headers: { "User-Agent": "AnimeStream/1.7.1 (Obsidian Desktop)" } });
      if (res.failure) throw Object.assign(new LibraryError("安装包下载失败，请稍后重试"), { diagnosticCode: res.failure.code });
      if (res.bytes !== asset.size || res.sha256 !== asset.sha256) {
        await fs.unlink(file).catch(() => {});
        throw new LibraryError("安装包校验没有通过，已删除下载的文件");
      }
      this.state.downloaded = { version: this.state.latest.version, file, sha256: res.sha256 };
      await this.plugin.save();
      return this.state.downloaded;
    });
  }
  async snapshot(client) {
    await client.login();
    const [torrents, transfer] = await Promise.all([client.json("torrents/info"), client.json("transfer/info")]);
    if (!Array.isArray(torrents)) throw new LibraryError("任务列表格式异常");
    return { torrents, transfer, engine: { running: !!this.plugin.downloads?.running, ledger: this.plugin.downloads?.data?.ledger } };
  }
  async preflight() { return idleCheck(await this.snapshot(this.plugin.qbitClient())); }
  get system() { return path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32"); }
  get powershell() { return path.win32.join(this.system, "WindowsPowerShell", "v1.0", "powershell.exe"); }
  // 只管理本机实例：Web UI 地址必须指向本机。
  local() {
    let url;
    try { url = new URL(this.plugin.settings.qbitUrl || ""); } catch { return false; }
    return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname);
  }
  async installLocation() {
    const out = await this.exec(path.win32.join(this.system, "reg.exe"), ["query", "HKLM\\Software\\qBittorrent", "/v", "InstallLocation"]);
    const dir = /InstallLocation\s+REG_SZ\s+(.+)\s*$/m.exec(out)?.[1]?.trim();
    if (!dir || !path.win32.isAbsolute(dir)) throw new LibraryError("没有找到 qBittorrent 的安装位置");
    return dir;
  }
  // 列出正在运行的 qbittorrent.exe 的完整路径；查询失败时抛错，不当作“已退出”。
  async processPaths() {
    let out;
    try {
      out = await this.exec(this.powershell, ["-NoProfile", "-NonInteractive", "-Command", "Get-Process -Name qbittorrent -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }"]);
    } catch { throw new LibraryError("无法读取本机进程列表，已停止升级"); }
    return String(out).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  }
  async waitFor(test, ms, step = 2000) {
    for (let waited = 0; waited <= ms; waited += step) { if (await test()) return true; await this.sleep(step); }
    return false;
  }
  launch(dir) {
    try {
      const child = this.spawn(path.win32.join(dir, "qbittorrent.exe"), [], { detached: true, stdio: "ignore", windowsHide: false });
      child.on?.("error", () => this.plugin.notify?.("无法启动 qBittorrent，请手动启动", true));
      child.unref?.();
      return true;
    } catch { this.plugin.notify?.("无法启动 qBittorrent，请手动启动", true); return false; }
  }
  // 以管理员身份运行安装程序：通过 Start-Process -Verb RunAs 触发 UAC，返回安装程序的退出码；用户取消 UAC 时返回 1223，15 分钟没有结束返回 -2。
  runInstaller(file) {
    const quoted = file.replace(/'/g, "''");
    const script = `try { $p = Start-Process -FilePath '${quoted}' -ArgumentList '/S' -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { if ($_.Exception.NativeErrorCode -eq 1223) { exit 1223 } else { exit 9999 } }`;
    return new Promise(resolve => {
      let child, timer;
      try { child = this.spawn(this.powershell, ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true }); }
      catch { resolve(-1); return; }
      timer = setTimeout(() => { try { child.kill?.(); } catch {} resolve(-2); }, 15 * 60000);
      timer.unref?.();
      child.on("exit", code => { clearTimeout(timer); resolve(code ?? -1); });
      child.on("error", () => { clearTimeout(timer); resolve(-1); });
    });
  }
  // 升级前重新核对安装包：必须在缓存目录内、文件名符合发行版命名、大小和 SHA-256 与发行页一致。
  async verifyPackage(ready) {
    const asset = this.state.latest?.asset, file = path.resolve(ready.file || "");
    if (!asset || path.dirname(file) !== path.resolve(this.folder) || path.basename(file) !== asset.name) throw new LibraryError("安装包位置或名称不对，请重新下载并校验");
    let data;
    try { data = await fs.readFile(file); } catch { throw new LibraryError("安装包已不存在，请重新下载并校验"); }
    const sha = require("node:crypto").createHash("sha256").update(data).digest("hex");
    if (data.length !== asset.size || sha !== asset.sha256) {
      await fs.unlink(file).catch(() => {});
      delete this.state.downloaded; await this.plugin.save();
      throw new LibraryError("安装包在下载后被改动过，已删除，请重新下载并校验");
    }
    return file;
  }
  // 记录现场 → 让客户端正常退出 → 以管理员身份运行安装程序（用户确认 UAC）→ 重新启动 → 核对版本与任务。
  upgrade() {
    return this.exclusive("upgrade", async () => {
      if (!this.supported) throw new LibraryError("自动升级目前只支持 Windows 安装版");
      if (!this.local()) throw new LibraryError("只能升级本机运行的 qBittorrent；当前 Web UI 地址不是本机");
      const ready = this.state.downloaded, target = this.state.latest?.version;
      if (!ready || ready.version !== target || this.status().kind !== "ready") throw new LibraryError("升级包还没准备好，请先下载并校验");
      const file = await this.verifyPackage(ready);
      const client = this.plugin.qbitClient();
      const before = await this.snapshot(client), check = idleCheck(before);
      if (!check.ok) throw new LibraryError(`现在不能升级：${check.blocks.join("；")}`);
      const dir = await this.installLocation(), exe = path.win32.join(dir, "qbittorrent.exe");
      const running = await this.processPaths();
      if (running.length !== 1 || running[0].toLowerCase() !== exe.toLowerCase())
        throw new LibraryError(running.length > 1 ? "本机运行着多个 qBittorrent，无法确定要升级哪一个" : "正在运行的 qBittorrent 不是安装版（可能是便携版），不能自动升级");
      const keep = before.torrents.map(t => ({ hash: t.hash, paused: PAUSED.has(t.state), ratio_limit: t.ratio_limit, seeding_time_limit: t.seeding_time_limit,
        save_path: t.save_path, category: t.category, tags: t.tags }));
      await fs.mkdir(this.folder, { recursive: true });
      await fs.writeFile(path.join(this.folder, "snapshot.json"), JSON.stringify({ at: new Date(this.now()).toISOString(), from: this.state.current, to: target, torrents: keep }));
      // 升级期间暂停插件新增下载；记录进行中的升级，Obsidian 中途关闭时下次启动可以接着恢复客户端。
      const engine = this.plugin.downloads, blockedBefore = engine?.blocked;
      if (engine) engine.blocked = "正在升级 qBittorrent，完成后继续下载";
      this.state.upgrading = { at: new Date(this.now()).toISOString(), dir, target };
      await this.plugin.save();
      this.plugin.logger?.record("qbit.upgrade.start", { code: "START" });
      try {
        // 退出请求可能在响应前就断开连接，是否退出以进程列表为准。
        await client.request("app/shutdown", {}).catch(() => {});
        const stopped = await this.waitFor(async () => (await this.processPaths()).length === 0, 120000);
        if (!stopped) throw new LibraryError("qBittorrent 收到退出请求后 2 分钟内没有退出，已停止升级，没有运行安装程序；如果它之后退出了，请手动启动");
        const code = await this.runInstaller(file);
        this.launch(dir);
        const back = await this.waitFor(async () => { try { await this.current(this.plugin.qbitClient()); return true; } catch { return false; } }, 120000);
        if (code !== 0) {
          const reason = code === 1223 ? "已取消管理员权限确认，没有升级" : code === -2 ? "安装程序 15 分钟内没有结束" : `安装程序没有成功（退出码 ${code}）`;
          throw new LibraryError(`${reason}；${back ? "原来的 qBittorrent 已重新启动" : "qBittorrent 没有恢复连接，请手动启动并检查"}`);
        }
        if (!back) {
          delete this.state.current; delete this.state.downloaded; await this.plugin.save();
          throw new LibraryError("安装已完成，但 qBittorrent 没有在 2 分钟内恢复连接，请手动启动，然后在设置里重新检查版本");
        }
        const after = await this.snapshot(this.plugin.qbitClient()), now = await this.current(this.plugin.qbitClient());
        const byHash = new Map(after.torrents.map(t => [t.hash, t]));
        const missing = keep.filter(t => !byHash.has(t.hash)).length;
        const unpaused = keep.filter(t => t.paused && byHash.has(t.hash) && !PAUSED.has(byHash.get(t.hash).state)).length;
        const limits = keep.filter(t => byHash.has(t.hash) && (byHash.get(t.hash).ratio_limit !== t.ratio_limit || byHash.get(t.hash).seeding_time_limit !== t.seeding_time_limit)).length;
        const moved = keep.filter(t => byHash.has(t.hash) && t.save_path != null && byHash.get(t.hash).save_path !== t.save_path).length;
        Object.assign(this.state, { current: now.version, upgradedAt: new Date(this.now()).toISOString() });
        delete this.state.downloaded;
        await this.plugin.save();
        await fs.unlink(file).catch(() => {});
        const problems = [now.version !== target && `版本仍是 ${now.version}`, missing && `${missing} 个任务没有找到`,
          unpaused && `${unpaused} 个原本暂停的任务不再暂停`, limits && `${limits} 个任务的分享率或做种时限变了`, moved && `${moved} 个任务的保存路径变了`].filter(Boolean);
        this.plugin.logger?.record("qbit.upgrade.done", { code: problems.length ? "MISMATCH" : "OK" });
        if (problems.length) throw new LibraryError(`升级完成，但核对发现：${problems.join("；")}。请在 qBittorrent 中检查`);
        this.plugin.notify?.(`qBittorrent 已升级到 ${now.version}，${keep.length} 个任务都在`);
        return { version: now.version, torrents: keep.length };
      } finally {
        delete this.state.upgrading;
        await this.plugin.save().catch(() => {});
        if (engine && engine.blocked === "正在升级 qBittorrent，完成后继续下载") engine.blocked = blockedBefore;
      }
    });
  }
  // 插件启动时调用：上次升级在中途被打断（例如 Obsidian 被关闭）且客户端连不上时，重新启动客户端并提示。
  async recover() {
    const run = this.state.upgrading;
    if (!run) return false;
    delete this.state.upgrading; await this.plugin.save().catch(() => {});
    try { await this.current(this.plugin.qbitClient()); return false; } catch {}
    if (!this.supported || !run.dir) { this.plugin.notify?.("上次 qBittorrent 升级被中断，客户端没有运行，请手动启动并检查", true); return true; }
    this.launch(run.dir);
    this.plugin.notify?.("上次 qBittorrent 升级被中断，已重新启动客户端；请在设置里重新检查版本", true);
    return true;
  }
  // 每分钟调用一次。新版本可下载时每个版本提醒一次；升级包就绪后，在维护时段内连续空闲 30 分钟（上传也低于 200 KB/s）时每天提醒一次。
  async remind() {
    if (this.plugin.settings.qbitUpgradeReminder === false || this.busy) { this.idleSince = null; return false; }
    const kind = this.status().kind, version = this.state.latest?.version;
    if (kind === "download" && this.state.notifiedVersion !== version) {
      this.state.notifiedVersion = version; await this.plugin.save();
      this.plugin.notify?.(`qBittorrent ${version} 可以升级了：打开设置 › 下载，先下载并校验安装包`);
      return true;
    }
    if (kind !== "ready" || !inWindow(this.now())) { this.idleSince = null; return false; }
    const snap = await this.snapshot(this.plugin.qbitClient()).catch(() => null);
    const check = snap ? idleCheck(snap) : { ok: false };
    if (!check.ok || Number(snap.transfer?.up_info_speed) >= UPLOAD_HINT) { this.idleSince = null; return false; }
    this.idleSince ??= this.now();
    const day = new Date(this.now() + 8 * 3600000).toISOString().slice(0, 10);
    if (this.now() - this.idleSince < IDLE_MINUTES * 60000 || this.remindedOn === day) return false;
    this.remindedOn = day;
    this.plugin.notify?.(`qBittorrent ${version} 已可以升级：打开设置 › 下载，点“升级…”`);
    return true;
  }
}

module.exports = { QbitUpgrade, parseVersion, compare, pickAsset, releaseInfo, matured, idleCheck, inWindow, RELEASES, PAUSED };
