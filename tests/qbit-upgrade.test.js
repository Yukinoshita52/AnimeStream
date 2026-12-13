"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const U = require("../qbit-upgrade");
const crypto = require("node:crypto");
const PAYLOAD = "test", SHA = crypto.createHash("sha256").update(PAYLOAD).digest("hex");

const asset = (version, lt = false, extra = {}) => ({
  name: `qbittorrent_enhanced_${version}_x64${lt ? "_LT2.1" : ""}_setup.exe`, size: 4,
  digest: "sha256:" + SHA,
  browser_download_url: `https://github.com/c0re100/qBittorrent-Enhanced-Edition/releases/download/release-${version}/qbittorrent_enhanced_${version}_x64${lt ? "_LT2.1" : ""}_setup.exe`, ...extra
});
const release = (version, extra = {}) => ({ tag_name: `release-${version}`, prerelease: false, published_at: "2026-10-01T00:00:00Z",
  assets: [asset(version), asset(version, true), { name: `qBittorrent-Enhanced-Edition-release-${version}-macOS-universal.dmg` }], ...extra });

test("版本号只认四段数字，按段比较", () => {
  assert.deepEqual(U.parseVersion("v5.2.4.10"), [5, 2, 4, 10]);
  assert.deepEqual(U.parseVersion("release-5.3.0.10"), [5, 3, 0, 10]);
  for (const bad of ["v5.2.4", "5.2.4.10-beta", "", null]) assert.equal(U.parseVersion(bad), null, String(bad));
  assert.equal(U.compare([5, 2, 4, 10], [5, 2, 10, 1]), -1);
  assert.equal(U.compare([5, 3, 0, 10], [5, 2, 9, 99]), 1);
  assert.equal(U.compare([5, 2, 4, 10], [5, 2, 4, 10]), 0);
});

test("选包：默认普通安装包，当前是 libtorrent 2.1 时选 LT2.1；缺摘要、非 GitHub 地址一律拒绝", () => {
  assert.equal(U.pickAsset(release("5.2.4.10"), "1.2.20.0").name, "qbittorrent_enhanced_5.2.4.10_x64_setup.exe");
  assert.equal(U.pickAsset(release("5.2.4.10"), "2.1.0.0").name, "qbittorrent_enhanced_5.2.4.10_x64_LT2.1_setup.exe");
  const noLt = release("5.2.4.10", { assets: [asset("5.2.4.10")] });
  assert.equal(U.pickAsset(noLt, "2.1.0.0"), null, "libtorrent 2.1 构建不应回退到普通包");
  assert.equal(U.pickAsset(release("5.2.4.10", { assets: [asset("5.2.4.10", false, { browser_download_url: "https://github.com:8443/c0re100/qBittorrent-Enhanced-Edition/releases/download/x/a.exe" })] }), ""), null);
  assert.equal(U.pickAsset(release("5.2.4.10", { assets: [asset("5.2.4.10", false, { digest: "" })] }), ""), null);
  assert.equal(U.pickAsset(release("5.2.4.10", { assets: [asset("5.2.4.10", false, { browser_download_url: "https://evil.test/a.exe" })] }), ""), null);
  assert.equal(U.pickAsset(release("5.2.4.10", { assets: [asset("5.2.4.9")] }), ""), null);
  assert.equal(U.releaseInfo(release("5.3.0.10", { prerelease: true })), null);
  assert.equal(U.releaseInfo(release("5.3.0.10")).version, "5.3.0.10");
});

test("发布满 3 天才提醒；提醒时段为 UTC+8 03:00–06:00", () => {
  const t = Date.parse("2026-11-01T00:00:00Z");
  assert.equal(U.matured("2026-11-01T00:00:00Z", t + 3 * 86400000 - 1), false);
  assert.equal(U.matured("2026-11-01T00:00:00Z", t + 3 * 86400000), true);
  assert.equal(U.matured(null, t), false);
  assert.equal(U.inWindow(Date.parse("2026-11-06T19:00:00Z")), true); // UTC+8 03:00
  assert.equal(U.inWindow(Date.parse("2026-11-06T21:59:00Z")), true); // 05:59
  assert.equal(U.inWindow(Date.parse("2026-11-06T22:00:00Z")), false); // 06:00
});

test("空闲检查：下载、校验、移动、排队中的未完成任务、插件下载和下载流量会阻止；上传只提示", () => {
  assert.equal(U.idleCheck({ torrents: [{ state: "stalledUP", progress: 1 }, { state: "pausedDL", progress: 0.3 }] }).ok, true);
  for (const state of ["downloading", "metaDL", "forcedMetaDL", "checkingUP", "moving", "checkingResumeData"]) assert.equal(U.idleCheck({ torrents: [{ state }] }).ok, false, state);
  assert.equal(U.idleCheck({ torrents: [{ state: "queuedDL", progress: 0.5 }] }).ok, false);
  assert.equal(U.idleCheck({ engine: { running: true } }).ok, false);
  assert.equal(U.idleCheck({ engine: { ledger: { a: { phase: "adding" } } } }).ok, false);
  assert.equal(U.idleCheck({ transfer: { dl_info_speed: 20 * 1024 } }).ok, false);
  const upload = U.idleCheck({ transfer: { up_info_speed: 512 * 1024 } });
  assert.equal(upload.ok, true); assert.match(upload.notes[0], /512 KB\/s/);
});

async function harness(t, { platform = "win32", torrents = [{ hash: "h1", state: "stalledUP", progress: 1, ratio_limit: 1, seeding_time_limit: -1, save_path: "D:/a" }, { hash: "h2", state: "pausedUP", progress: 1, ratio_limit: 2, seeding_time_limit: -1, save_path: "D:/b" }],
  installerExit = 0, sha, url = "http://127.0.0.1:8080", processes = null, neverStops = false, noReturn = false, psFails = false } = {}) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "ml-upgrade-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const exe = "C:\\Program Files\\qBittorrent\\qbittorrent.exe";
  let version = "v5.2.4.10", running = true;
  const calls = [], notices = [];
  const client = {
    login: async () => { if (!running || noReturn && version !== "v5.2.4.10") throw new Error("offline"); return version; },
    request: async (route, params) => { calls.push(route); if (route === "app/version") { if (!running) throw new Error("offline"); return { text: version }; } if (route === "app/shutdown" && !neverStops) running = false; return { text: "" }; },
    json: async route => route === "torrents/info" ? torrents.map(x => ({ ...x })) : route === "app/buildInfo" ? { libtorrent: "1.2.20.0" } : { dl_info_speed: 0, up_info_speed: 0 }
  };
  const plugin = {
    state: { qbitUpgrade: {} }, settings: { qbitUrl: url }, qbitClient: () => client, save: async () => {}, notify: text => notices.push(text), notifyQbitSettings() {}, logger: { record() {} },
    downloads: { blocked: null },
    nativeNetwork: {
      request: async () => ({ status: 200, text: JSON.stringify(release("5.3.0.10", { published_at: "2026-11-01T00:00:00Z" })) }),
      download: async ({ file }) => { await fs.writeFile(file, PAYLOAD); return { status: 200, bytes: 4, sha256: sha || SHA }; }
    }
  };
  const exec = async (file, args) => {
    if (/reg\.exe$/i.test(file)) return "\r\nHKEY_LOCAL_MACHINE\\Software\\qBittorrent\r\n    InstallLocation    REG_SZ    C:\\Program Files\\qBittorrent\r\n";
    if (/powershell\.exe$/i.test(file)) { if (psFails) throw new Error("denied"); return processes ?? (running ? exe + "\r\n" : ""); }
    throw new Error("unexpected " + file);
  };
  const spawned = [];
  const spawn = (file, args) => {
    spawned.push([file, ...args]);
    const handlers = {};
    if (args.includes("-Command")) setTimeout(() => { if (installerExit === 0) version = "v5.3.0.10"; handlers.exit?.(installerExit); }, 0);
    else if (!noReturn) running = true;
    return { on: (event, fn) => { handlers[event] = fn; }, unref() {}, kill() {} };
  };
  const up = new U.QbitUpgrade(plugin, { now: () => Date.parse("2026-11-07T19:30:00Z"), platform, exec, spawn, sleep: async () => {}, folder });
  return { up, plugin, calls, spawned, notices, client, exe };
}

test("检查更新后按状态给出下一步：满 3 天可下载，校验通过后可升级；跳过的版本不再提示", async t => {
  const h = await harness(t);
  await h.up.check();
  assert.equal(h.up.state.current, "5.2.4.10");
  assert.equal(h.up.state.latest.version, "5.3.0.10");
  assert.equal(h.up.status().kind, "download");
  await h.up.download();
  assert.equal(h.up.status().kind, "ready");
  await h.up.skip();
  assert.equal(h.up.status().kind, "skipped");
  const mac = await harness(t, { platform: "darwin" });
  await mac.up.check();
  assert.equal(mac.up.status().kind, "unsupported");
});

test("安装包摘要不符时删除文件，不进入可升级状态", async t => {
  const h = await harness(t, { sha: "b".repeat(64) });
  await h.up.check();
  await assert.rejects(h.up.download(), /校验没有通过/);
  assert.equal(h.up.status().kind, "download");
  assert.deepEqual(await fs.readdir(h.up.folder), []);
});

test("升级：退出、静默安装、重新启动并核对版本与暂停状态", async t => {
  const h = await harness(t);
  await h.up.check(); await h.up.download();
  const result = await h.up.upgrade();
  assert.deepEqual(result, { version: "5.3.0.10", torrents: 2 });
  assert(h.calls.includes("app/shutdown"));
  assert(h.spawned[0].join(" ").includes("Start-Process") && h.spawned[0].join(" ").includes("-Verb RunAs"), "安装程序应以管理员身份启动");
  assert.equal(h.spawned[1][0], h.exe);
  assert.equal(h.plugin.downloads.blocked, null, "升级结束后应恢复插件下载");
  assert.equal(h.up.state.upgrading, undefined);
  assert.equal(h.up.state.current, "5.3.0.10");
  assert.equal(h.up.state.downloaded, undefined);
  assert.match(h.notices.at(-1), /已升级到 5\.3\.0\.10/);
});

test("拒绝 UAC 时用原版本重新启动并说明；有任务在下载时拒绝升级且不退出客户端", async t => {
  const denied = await harness(t, { installerExit: 1223 });
  await denied.up.check(); await denied.up.download();
  await assert.rejects(denied.up.upgrade(), /已取消管理员权限确认/);
  assert.equal(denied.spawned.length, 2, "应重新启动原来的客户端");
  assert.equal(denied.up.state.current, "5.2.4.10");
  const busy = await harness(t, { torrents: [{ hash: "h1", state: "downloading", progress: 0.2 }] });
  await busy.up.check(); await busy.up.download();
  await assert.rejects(busy.up.upgrade(), /现在不能升级：有 1 个任务正在下载/);
  assert(!busy.calls.includes("app/shutdown"));
});

test("升级前的安全检查：非本机地址、多个实例、便携版、进程查询失败、安装包被改动，都在退出客户端之前停止", async t => {
  const cases = [
    [{ url: "http://192.168.1.20:8080" }, /不是本机/],
    [{ processes: "C:\\Program Files\\qBittorrent\\qbittorrent.exe\r\nD:\\Portable\\qbittorrent.exe\r\n" }, /多个 qBittorrent/],
    [{ processes: "D:\\Portable\\qbittorrent.exe\r\n" }, /不是安装版/],
    [{ psFails: true }, /无法读取本机进程列表/]
  ];
  for (const [options, message] of cases) {
    const h = await harness(t, options);
    await h.up.check(); await h.up.download();
    await assert.rejects(h.up.upgrade(), message);
    assert(!h.calls.includes("app/shutdown"), `${message} 时不应退出客户端`);
  }
  const tampered = await harness(t);
  await tampered.up.check(); await tampered.up.download();
  await fs.writeFile(tampered.up.state.downloaded.file, "evil");
  await assert.rejects(tampered.up.upgrade(), /被改动过/);
  assert(!tampered.calls.includes("app/shutdown"));
  assert.equal(tampered.up.status().kind, "download");
});

test("失败路径：退出超时不运行安装程序；安装成功但连不上时清掉陈旧状态；中断后下次启动恢复客户端", async t => {
  const slow = await harness(t, { neverStops: true });
  await slow.up.check(); await slow.up.download();
  await assert.rejects(slow.up.upgrade(), /2 分钟内没有退出/);
  assert.equal(slow.spawned.length, 0, "没有退出时不应运行安装程序");
  assert.equal(slow.plugin.downloads.blocked, null);
  const lost = await harness(t, { noReturn: true });
  await lost.up.check(); await lost.up.download();
  await assert.rejects(lost.up.upgrade(), /没有在 2 分钟内恢复连接/);
  assert.equal(lost.up.state.current, undefined);
  assert.equal(lost.up.status().kind, "unknown");
  const interrupted = await harness(t);
  interrupted.up.state.upgrading = { dir: "C:\\Program Files\\qBittorrent", target: "5.3.0.10" };
  interrupted.client.login = async () => { throw new Error("offline"); };
  assert.equal(await interrupted.up.recover(), true);
  assert.equal(interrupted.spawned[0][0], interrupted.exe);
  assert.equal(interrupted.up.state.upgrading, undefined);
});

test("提醒：只在维护时段、升级包就绪且连续空闲 30 分钟后提醒，每天一次", async t => {
  const h = await harness(t);
  await h.up.check();
  assert.equal(await h.up.remind(), true, "新版本可下载时应提醒一次");
  assert.equal(await h.up.remind(), false, "同一版本不应重复提醒下载");
  await h.up.download();
  let now = Date.parse("2026-11-07T19:30:00Z"); // UTC+8 03:30
  h.up.now = () => now;
  assert.equal(await h.up.remind(), false);
  now += 31 * 60000;
  assert.equal(await h.up.remind(), true);
  now += 10 * 60000;
  assert.equal(await h.up.remind(), false, "同一天不应重复提醒");
  h.plugin.settings.qbitUpgradeReminder = false;
  h.up.remindedOn = "";
  assert.equal(await h.up.remind(), false);
});
