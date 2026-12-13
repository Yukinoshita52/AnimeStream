"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  crypto = require("node:crypto");
const M = require("../download-model"),
  { DownloadEngine, shareLimits } = require("../download-engine");
const info = Buffer.from("d6:lengthi4e4:name8:test.mkv6:pieces20:" + "a".repeat(20) + "e"),
  torrent = Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]),
  hash = crypto.createHash("sha1").update(info).digest("hex");
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ml-downloads-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new M.Store(path.join(root, "downloads.json"));
  await store.load();
  const resource = M.resource({
    title: "[Group] 测试动画 - 01 [1080P][CHS]",
    downloadUrl: `https://mikanani.me/Download/${hash}.torrent`,
    workId: "1",
    workName: "测试动画"
  });
  await store.update(data => {
    M.merge(data, [resource], root);
    data.works["1"].rules.enabled = true;
    data.works["1"].rules.folderSource = "custom";
    delete data.works["1"].rules.folderIssue;
  });
  const preferences = { max_ratio_enabled: true, max_ratio: 1.35 },
    tasks = [],
    writes = [],
    files = new Map(),
    client = {
      base: "http://127.0.0.1:8070",
      login: async () => "v5.2.3",
      json: async route => {
        if (route === "app/preferences") return { ...preferences };
        if (route === "rss/rules") return {};
        if (route.startsWith("torrents/info")) return JSON.parse(JSON.stringify(tasks));
        if (route.startsWith("torrents/files")) return JSON.parse(JSON.stringify(files.get(hash) || []));
        throw new Error("unexpected " + route);
      },
      request: async (route, params) => {
        writes.push({ route, params });
        if (route === "torrents/add") {
          assert.equal(params.stopped, "true");
          assert.equal(params.autoTMM, "false");
          if (!tasks.some(t => t.hash === hash)) {
            tasks.push({
              hash,
              save_path: params.savepath,
              state: "stoppedDL",
              progress: 0,
              tags: "media-library",
              ratio: 0,
              ratio_limit: params.ratioLimit,
              seeding_time_limit: params.seedingTimeLimit,
              inactive_seeding_time_limit: params.inactiveSeedingTimeLimit,
              share_limit_action: params.shareLimitAction
            });
            files.set(hash, [{ name: "test.mkv", size: 4, progress: 0, priority: 1 }]);
          }
        } else if (route === "torrents/start") tasks[0].state = tasks[0].progress === 1 ? "stalledUP" : "downloading";
        else if (route === "torrents/setShareLimits")
          Object.assign(
            tasks.find(t => t.hash === params.hashes),
            {
              ratio_limit: params.ratioLimit,
              seeding_time_limit: params.seedingTimeLimit,
              inactive_seeding_time_limit: params.inactiveSeedingTimeLimit,
              share_limit_action: params.shareLimitAction
            }
          );
        else if (route === "torrents/recheck") tasks[0].state = "checkingDL";
        else if (route === "torrents/renameFile") files.get(hash)[0].name = params.newPath;
        else throw new Error("unexpected mutation " + route);
        return { status: 200, text: "Ok." };
      }
    };
  const notices = [],
    plugin = {
      settings: { downloadRoot: root, autoDownloads: true, downloadIntervalMinutes: 30 },
      app: { vault: { adapter: { getBasePath: () => root } } },
      nativeNetwork: { request: async () => ({ status: 200, base64: torrent.toString("base64") }) },
      qbitClient: () => client,
      notifyQbitSettings() {},
      notify: (...v) => notices.push(v),
      logger: { record() {} }
    };
  const engine = new DownloadEngine(plugin, { store, sleep: async () => {} });
  t.after(() => engine.dispose());
  return {
    root,
    store,
    resource,
    engine,
    plugin,
    tasks,
    writes,
    files,
    client,
    preferences,
    work: () => store.data.works["1"]
  };
}
test("种子清单核对真实infohash，拒绝越界、截断、非支持元数据和危险名称", () => {
  assert.deepEqual(M.torrentManifest(torrent), { hash, files: [{ name: "test.mkv", size: 4 }], multi: false });
  for (const value of [Buffer.from("html"), torrent.subarray(0, -2), Buffer.from("d4:infod4:name2:..6:lengthi4eee")])
    assert.throws(() => M.torrentManifest(value));
  assert.throws(() => M.resource({ title: "x", downloadUrl: "https://evil.test/x.torrent" }));
  assert.throws(() => M.targetFiles(M.torrentManifest(torrent), "../x"));
  assert.throws(() => M.targetFiles(M.torrentManifest(torrent), "library.json"));
  assert.deepEqual(M.targetFiles({ multi: true, files: [{ name: "old/a.mkv", size: 1 }] }, "新目录"), [
    { name: "新目录/a.mkv", size: 1 }
  ]);
  const name = "[ANi] 彈珠汽水瓶裡的千歲同學 - 16 [1080P][CHT].mp4",
    body = Buffer.concat([
      Buffer.from(`d6:lengthi4e4:name${Buffer.byteLength(name)}:`),
      Buffer.from(name),
      Buffer.from("6:pieces20:" + "a".repeat(20) + "e")
    ]);
  const actual = Buffer.concat([Buffer.from("d4:info"), body, Buffer.from("e")]);
  assert.equal(M.torrentManifest(actual).files[0].name, name);
});
test("资源目录保存规则和忽略项，远端移出RSS或重载不会丢失", async t => {
  const f = await fixture(t);
  await f.store.update(d => {
    d.works["1"].rules.overrides[hash] = { ignore: true, folder: path.join(f.root, "自定义"), name: "new" };
    M.merge(d, [], f.root);
  });
  const next = new M.Store(f.store.file);
  await next.load();
  assert.equal(next.data.works["1"].rules.overrides[hash].ignore, true);
  assert(next.data.resources[hash]);
  assert(!JSON.stringify(next.data).includes("token="));
  const raw = await fs.readFile(f.store.file, "utf8");
  await fs.writeFile(f.store.file, raw + " ");
  await assert.rejects(
    f.store.update(() => {}),
    /其他程序修改/
  );
});
test("空目录只添加一次，先停止添加、配置名称再启动，重开仍不重复", async t => {
  const f = await fixture(t);
  await f.store.update(
    d => (d.works["1"].rules.overrides[hash] = { name: "我的动画 - 01", folder: path.join(f.root, "自定义") })
  );
  await f.engine.reconcile();
  assert.deepEqual(
    f.writes.map(w => w.route),
    ["torrents/add", "torrents/renameFile", "torrents/start"]
  );
  assert.equal(f.files.get(hash)[0].name, "我的动画 - 01.mkv");
  assert.equal(f.tasks[0].save_path, path.join(f.root, "自定义"));
  const next = new M.Store(f.store.file);
  await next.load();
  const e = new DownloadEngine(f.plugin, { store: next, sleep: async () => {} });
  await e.reconcile();
  e.dispose();
  assert.equal(f.writes.filter(w => w.route === "torrents/add").length, 1);
});
test("完整本地文件先校验，不下载；任务删除后仍依实际文件跳过", async t => {
  const f = await fixture(t),
    folder = f.work().rules.folder;
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, "test.mkv"), "test");
  await f.engine.reconcile({ apply: false });
  assert.equal(f.engine.rows[0].status, "verify");
  assert.equal(f.writes.length, 0);
  await f.engine.reconcile();
  assert.deepEqual(
    f.writes.map(w => w.route),
    ["torrents/add", "torrents/recheck"]
  );
  f.tasks[0].progress = 1;
  f.tasks[0].state = "stoppedUP";
  f.files.get(hash)[0].progress = 1;
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "complete");
  assert.equal(f.tasks[0].state, "stalledUP");
  assert.equal(f.writes.at(-1).route, "torrents/start");
  f.tasks.length = 0;
  f.writes.length = 0;
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "complete");
  assert.equal(f.writes.length, 0);
});
test("只有完成记录但文件被删时重新补齐；下载一半和用户暂停不重复或擅自恢复", async t => {
  const f = await fixture(t);
  await f.store.update(
    d =>
      (d.ledger[hash] = {
        phase: "complete",
        owned: true,
        proof: [{ path: path.join(f.root, "deleted.mkv"), size: 4, mtimeMs: 1 }]
      })
  );
  await f.engine.reconcile();
  assert.equal(f.writes.filter(w => w.route === "torrents/add").length, 1);
  f.tasks[0].progress = 0.5;
  f.tasks[0].state = "stoppedDL";
  f.writes.length = 0;
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "paused");
  assert.equal(f.writes.length, 0);
});
test("同一集不同版本需选择，单条忽略与过滤持久有效", async t => {
  const f = await fixture(t),
    other = M.resource({
      title: "[Group] 测试动画 - 01 [1080P][CHT]",
      downloadUrl: `https://mikanani.me/Download/${"b".repeat(40)}.torrent`,
      workId: "1",
      workName: "测试动画"
    });
  await f.store.update(d => M.merge(d, [other], f.root));
  let rows = M.choices(f.store.data, f.work());
  assert(rows.every(r => r.reason === "ambiguous"));
  await f.store.update(d => (d.works["1"].rules.overrides[hash] = { selected: true }));
  rows = M.choices(f.store.data, f.work());
  assert.equal(rows.find(r => r.resource.id === hash).reason, "eligible");
  assert.equal(rows.find(r => r.resource.id === other.id).reason, "filtered");
  await f.store.update(d => (d.works["1"].rules.overrides[hash] = { ignore: true }));
  await f.engine.reconcile();
  assert.equal(f.writes.length, 0);
});
test("预览不添加或启动任务，外部同名文件冲突不被覆盖", async t => {
  const f = await fixture(t);
  await f.engine.reconcile({ apply: false });
  assert.equal(f.engine.rows[0].status, "missing");
  assert.equal(f.writes.length, 0);
  const folder = f.work().rules.folder;
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, "test.mkv"), "different");
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "conflict");
  assert.equal(f.writes.length, 0);
});
test("已有其他目录的任务不移动、不重命名、不重复添加", async t => {
  const f = await fixture(t);
  f.tasks.push({ hash, save_path: path.join(f.root, "elsewhere"), progress: 0.2, state: "downloading", tags: "" });
  f.files.set(hash, [{ name: "test.mkv", size: 4, priority: 1, progress: 0.2 }]);
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "conflict");
  assert.equal(f.writes.length, 0);
});
test("添加响应丢失后按hash恢复配置，失败队列保存并退避，不再添加同任务", async t => {
  const f = await fixture(t),
    send = f.client.request;
  f.client.request = async (route, params) => {
    const result = await send(route, params);
    if (route === "torrents/add") throw new Error("private raw error");
    return result;
  };
  await f.engine.reconcile();
  assert.equal(f.store.data.ledger[hash].phase, "adding");
  assert(f.store.data.ledger[hash].nextRetry);
  assert(!JSON.stringify(f.store.data).includes("private raw error"));
  f.client.request = send;
  await f.engine.reconcile();
  assert.equal(f.writes.filter(w => w.route === "torrents/add").length, 1);
  assert.equal(f.store.data.ledger[hash].phase, "downloading");
});
test("规则在网络请求期间被关闭时停止添加，取消执行后不再发任务", async t => {
  const f = await fixture(t),
    old = f.plugin.nativeNetwork.request;
  f.plugin.nativeNetwork.request = async args => {
    await f.store.update(d => (d.works["1"].rules.enabled = false));
    return old(args);
  };
  await f.engine.reconcile();
  assert.equal(f.writes.length, 0);
  f.engine.dispose();
  await assert.rejects(f.engine.reconcile(), /已停止/);
});
test("读取元数据失败后等待退避，保存修正规则后可立即再试", async t => {
  const f = await fixture(t);
  let requests = 0;
  f.plugin.nativeNetwork.request = async () => {
    requests++;
    throw new Error("raw private payload");
  };
  await f.engine.reconcile();
  await f.engine.reconcile();
  assert.equal(requests, 1);
  assert.equal(f.engine.rows[0].status, "waiting");
  f.plugin.settings.autoDownloads = false;
  await f.engine.saveRules("1", f.work().name, f.work().rules);
  await f.engine.reconcile();
  assert.equal(requests, 2);
});
test("连接配置在元数据读取期间变化时不向旧客户端下载任务", async t => {
  const f = await fixture(t);
  let identity = "old";
  f.plugin.qbitSettingsIdentity = () => identity;
  const original = f.plugin.nativeNetwork.request;
  f.plugin.nativeNetwork.request = async options => {
    identity = "new";
    return original(options);
  };
  await f.engine.reconcile();
  assert.equal(f.writes.length, 0);
  assert.equal(f.engine.rows[0].status, "failed");
});
test("远端RSS失败时保留目录与忽略规则，并允许用缓存继续核对", async t => {
  const f = await fixture(t),
    url = "https://mikanani.me/RSS/MyBangumi?token=fixture-private";
  f.plugin.rssDownloads = { source: () => url };
  await f.store.update(d => {
    d.sourceHash = crypto.createHash("sha256").update(url).digest("hex");
    d.works["1"].rules.overrides[hash] = { ignore: true };
  });
  f.plugin.nativeNetwork.request = async () => ({ failure: { code: "TIMEOUT" } });
  await f.engine.discover();
  assert.equal(Object.keys(f.store.data.resources).length, 1);
  assert(f.work().rules.overrides[hash].ignore);
  assert(f.engine.warning);
  await f.engine.reconcile();
  assert.equal(f.writes.length, 0);
  assert.equal(f.engine.rows[0].status, "ignored");
});
test("重新创建引擎后start会自动启动一次比对，dispose清理定时器", async t => {
  const f = await fixture(t);
  f.plugin.settings.mikanRssSecret = "rss";
  let discovered = 0,
    compared = 0;
  const busy = [];
  f.engine.listeners.add(() => busy.push(!!f.engine.running));
  f.engine.discover = async () => {
    discovered++;
  };
  f.engine.reconcile = async () => {
    compared++;
    return [];
  };
  f.engine.start();
  await f.engine.running;
  assert.equal(discovered, 1);
  assert.equal(compared, 1);
  assert(busy.includes(true));
  assert(f.engine.timer);
  f.engine.dispose();
  assert(f.engine.disposed);
});
test("不同种子占用同一个目标文件时不添加任务，避免互相覆盖", async t => {
  const f = await fixture(t),
    other = "b".repeat(40);
  f.tasks.push({ hash: other, save_path: f.work().rules.folder, progress: 0, state: "downloading", tags: "" });
  const read = f.client.json;
  f.client.json = async route =>
    route === `torrents/files?hash=${other}` ? [{ name: "test.mkv", size: 4, progress: 0, priority: 1 }] : read(route);
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "conflict");
  assert.equal(f.writes.length, 0);
});
test("添加响应不确定但尚未返回任务时，持久下载意图仍保留文件占用", async t => {
  const f = await fixture(t);
  await f.store.update(
    d =>
      (d.ledger["b".repeat(40)] = {
        phase: "adding",
        owned: true,
        targets: [path.join(f.work().rules.folder, "test.mkv")]
      })
  );
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "conflict");
  assert.equal(f.writes.length, 0);
});
test("新作品目录保留发布组方括号与名称，现有自定义目录不被刷新覆盖", async t => {
  assert.equal(M.folderName({ name: "乱马1/2" }, "Group"), "[Group] 乱马1 2");
  assert.equal(M.folderName({ name: "冰菓" }), "冰菓");
  assert.equal(M.folderName({ name: "CON" }), "_CON");
  const f = await fixture(t),
    custom = path.join(f.root, "[ANi] 自定义 第二部分");
  await f.store.update(d => {
    d.works["1"].rules.folder = custom;
    M.merge(d, [f.resource], f.root);
  });
  assert.equal(f.work().rules.folder, custom);
});

test("做种目标至少1，保留更高或无限分享，两个时间限制均关闭且达标不删除", () => {
  const defaults = { max_ratio_enabled: true, max_ratio: 1.35 };
  const expected = ratioLimit => ({
    ratioLimit,
    seedingTimeLimit: -1,
    inactiveSeedingTimeLimit: -1,
    shareLimitAction: "Stop"
  });
  assert.deepEqual(shareLimits(null, defaults), expected(1.35));
  assert.deepEqual(shareLimits(null, { max_ratio_enabled: true, max_ratio: 0 }), expected(1));
  assert.deepEqual(shareLimits(null, { max_ratio_enabled: false, max_ratio: 0 }), expected(-1));
  for (const [task, ratio] of [
    [{ ratio_limit: 0.2 }, 1],
    [{ ratio_limit: 3 }, 3],
    [{ ratio_limit: -1 }, -1],
    [{ ratio_limit: -2, max_ratio: 1.8 }, 1.8],
    [{ ratio_limit: -2, max_ratio: -1 }, -1]
  ])
    assert.deepEqual(shareLimits(task, defaults), expected(ratio));
  assert.throws(() => shareLimits(null, {}), /无法读取/);
  assert.throws(() => shareLimits({ ratio_limit: -5 }, defaults), /无效/);
});

test("新任务从添加时固定做种策略，完成后不停止、不删除，重复比对幂等", async t => {
  const f = await fixture(t);
  await f.engine.reconcile();
  const params = f.writes[0].params;
  assert.equal(params.ratioLimit, 1.35);
  assert.equal(params.seedingTimeLimit, -1);
  assert.equal(params.inactiveSeedingTimeLimit, -1);
  assert.equal(params.shareLimitAction, "Stop");
  assert.equal(params.stopCondition, "None");
  await fs.writeFile(path.join(f.tasks[0].save_path, "test.mkv"), "test");
  f.tasks[0].progress = 1;
  f.tasks[0].state = "uploading";
  f.files.get(hash)[0].progress = 1;
  f.writes.length = 0;
  await f.engine.reconcile();
  await f.engine.reconcile();
  assert.equal(f.tasks[0].state, "uploading");
  assert.deepEqual(f.writes, []);
});

test("已有归属任务覆盖提前停止和自动删除设置，预览不写，用户暂停仍保持暂停", async t => {
  const f = await fixture(t);
  await f.engine.reconcile();
  await fs.writeFile(path.join(f.tasks[0].save_path, "test.mkv"), "test");
  Object.assign(f.tasks[0], {
    progress: 1,
    state: "stoppedUP",
    ratio_limit: -2,
    max_ratio: 1.35,
    seeding_time_limit: 0,
    inactive_seeding_time_limit: 0,
    share_limit_action: "RemoveWithContent"
  });
  f.files.get(hash)[0].progress = 1;
  await f.store.update(d => {
    d.ledger[hash].phase = "complete";
  });
  f.writes.length = 0;
  await f.engine.reconcile({ apply: false });
  assert.deepEqual(f.writes, []);
  await f.engine.reconcile();
  assert.deepEqual(
    f.writes.map(w => w.route),
    ["torrents/setShareLimits"]
  );
  assert.equal(f.tasks[0].ratio_limit, 1.35);
  assert.equal(f.tasks[0].share_limit_action, "Stop");
  assert.equal(f.tasks[0].state, "stoppedUP");
  f.writes.length = 0;
  await f.engine.reconcile();
  assert.deepEqual(f.writes, []);
});

test("本地文件完成校验后才启动做种，校验中即使进度100%也不抢先启动", async t => {
  const f = await fixture(t);
  await fs.mkdir(f.work().rules.folder, { recursive: true });
  await fs.writeFile(path.join(f.work().rules.folder, "test.mkv"), "test");
  await f.engine.reconcile();
  f.tasks[0].progress = 1;
  f.tasks[0].state = "checkingUP";
  f.files.get(hash)[0].progress = 1;
  f.writes.length = 0;
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "checking");
  assert.deepEqual(f.writes, []);
  assert.equal(f.store.data.ledger[hash].phase, "checking");
  f.tasks[0].state = "stoppedUP";
  await f.engine.reconcile();
  assert.equal(f.tasks[0].state, "stalledUP");
  assert.equal(f.store.data.ledger[hash].phase, "complete");
  assert.deepEqual(
    f.writes.map(w => w.route),
    ["torrents/start"]
  );
  f.tasks[0].state = "stoppedUP";
  f.writes.length = 0;
  await f.engine.reconcile();
  assert.deepEqual(f.writes, []);
});

test("分享设置未被客户端接受时不启动，保留待配置记录后续重试", async t => {
  const f = await fixture(t),
    send = f.client.request;
  f.client.request = async (route, params) => {
    if (route === "torrents/setShareLimits") {
      f.writes.push({ route, params });
      return { status: 200, text: "" };
    }
    const reply = await send(route, params);
    if (route === "torrents/add") Object.assign(f.tasks[0], { ratio_limit: -2, max_ratio: 0.2, seeding_time_limit: 0 });
    return reply;
  };
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "failed");
  assert.equal(f.tasks[0].state, "stoppedDL");
  assert(!f.writes.some(w => w.route === "torrents/start"));
  assert(f.store.data.ledger[hash].nextRetry);
  f.client.request = send;
  await f.engine.reconcile();
  assert.equal(f.tasks[0].ratio_limit, 1);
  assert.equal(f.tasks[0].state, "downloading");
  assert.equal(f.writes.filter(w => w.route === "torrents/add").length, 1);
});

test("无归属标记或目录不符的外部任务不修改分享限制", async t => {
  const f = await fixture(t);
  await f.engine.reconcile();
  const task = f.tasks[0],
    rules = JSON.stringify(f.work().rules);
  task.ratio_limit = 0;
  task.tags = "other";
  f.writes.length = 0;
  await f.engine.ensureSharing(task, f.client, f.work(), rules);
  assert.deepEqual(f.writes, []);
  task.tags = "media-library";
  task.save_path = path.join(f.root, "elsewhere");
  await f.engine.ensureSharing(task, f.client, f.work(), rules);
  assert.deepEqual(f.writes, []);
});

test("客户端异步应用做种设置时等待读取确认，只写一次并在确认后启动", async t => {
  const f = await fixture(t),
    send = f.client.request,
    read = f.client.json;
  let stale = 0;
  f.client.request = async (route, params) => {
    const reply = await send(route, params);
    if (route === "torrents/add") Object.assign(f.tasks[0], { ratio_limit: 0, seeding_time_limit: 0 });
    if (route === "torrents/setShareLimits") stale = 2;
    return reply;
  };
  f.client.json = async route => {
    const result = await read(route);
    if (route.startsWith("torrents/info") && stale-- > 0)
      Object.assign(result[0], { ratio_limit: 0, seeding_time_limit: 0 });
    return result;
  };
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "downloading");
  assert.equal(f.tasks[0].state, "downloading");
  assert.equal(f.writes.filter(w => w.route === "torrents/setShareLimits").length, 1);
  assert.equal(f.writes.at(-1).route, "torrents/start");
});

const deferred = () => {
  let resolve;
  const promise = new Promise(r => (resolve = r));
  return { promise, resolve };
};
async function secondWork(f) {
  const r = M.resource({
    title: "[Other] 第二部 - 01 [1080P]",
    downloadUrl: `https://mikanani.me/Download/${"b".repeat(40)}.torrent`,
    workId: "2",
    workName: "第二部"
  });
  await f.store.update(d => {
    M.merge(d, [r], f.root);
    d.works["2"].rules.enabled = true;
    d.works["2"].rules.folderSource = "custom";
    delete d.works["2"].rules.folderIssue;
  });
  return r;
}

test("后台网络未结束时不同作品均可保存，变更合并到后续比对且只补查改动作品", async t => {
  const f = await fixture(t);
  await secondWork(f);
  const started = deferred(),
    gate = deferred(),
    lookups = [],
    snapshots = [];
  let fullRefresh = 0;
  f.engine.discover = async () => {
    fullRefresh++;
    started.resolve();
    await gate.promise;
  };
  f.engine.discoverWorks = async ids => lookups.push(ids);
  f.engine.reconcile = async () => {
    snapshots.push(Object.fromEntries(Object.values(f.store.data.works).map(w => [w.id, w.rules.include])));
    return [];
  };
  const initial = f.engine.request({ quiet: true });
  await started.promise;
  await Promise.all([
    f.engine.saveRules("1", f.work().name, { ...f.work().rules, include: "第一部新规则" }),
    f.engine.saveRules("2", "第二部", { ...f.store.data.works["2"].rules, include: "第二部新规则" })
  ]);
  assert.equal(f.engine.running, initial);
  assert.equal(f.store.data.works["1"].rules.include, "第一部新规则");
  assert.equal(f.store.data.works["2"].rules.include, "第二部新规则");
  assert.equal(snapshots.length, 0);
  gate.resolve();
  await initial;
  if (f.engine.running) await f.engine.running;
  assert.equal(fullRefresh, 1);
  assert.deepEqual(lookups, [["1", "2"]]);
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots[1], { 1: "第一部新规则", 2: "第二部新规则" });
  assert.equal(f.engine.pendingWorks.size, 0);
});

test("补查期间再次保存不会被正在运行的Promise吞掉，结束后继续处理最新规则", async t => {
  const f = await fixture(t);
  await secondWork(f);
  const started = deferred(),
    gate = deferred(),
    lookups = [];
  f.engine.discoverWorks = async ids => {
    lookups.push(ids);
    if (lookups.length === 1) {
      started.resolve();
      await gate.promise;
    }
  };
  f.engine.reconcile = async () => [];
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, include: "第一次" });
  await started.promise;
  await f.engine.saveRules("2", "第二部", { ...f.store.data.works["2"].rules, include: "新规则" });
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, include: "第二次" });
  const initial = f.engine.running;
  gate.resolve();
  await initial;
  if (f.engine.running) await f.engine.running;
  assert.deepEqual(lookups, [["1"], ["2", "1"]]);
  assert.equal(f.work().rules.include, "第二次");
  assert.equal(f.store.data.works["2"].rules.include, "新规则");
});

test("规则在调用保存时拍快照，等待落盘时继续编辑不篡改已提交内容", async t => {
  const f = await fixture(t);
  f.plugin.settings.autoDownloads = false;
  const gate = deferred(),
    rules = JSON.parse(JSON.stringify(f.work().rules));
  rules.include = "点击保存时";
  f.store.pending = gate.promise;
  const saving = f.engine.saveRules("1", f.work().name, rules);
  rules.include = "继续编辑";
  rules.overrides[hash] = { ignore: true };
  gate.resolve();
  await saving;
  assert.equal(f.work().rules.include, "点击保存时");
  assert.deepEqual(f.work().rules.overrides, {});
  assert.equal(f.writes.length, 0);
  assert.equal(f.engine.pendingWorks.size, 0);
});

test("发布组及关键词是展示与下载的共同约束，旧单条勾选不能绕过筛选", async t => {
  const f = await fixture(t),
    other = M.resource({
      title: "[Other] 测试动画 - 01 [720P][CHT]",
      downloadUrl: `https://mikanani.me/Download/${"b".repeat(40)}.torrent`,
      workId: "1",
      workName: "测试动画"
    });
  await f.store.update(d => {
    M.merge(d, [other], f.root);
    d.works["1"].rules.overrides[other.id] = { selected: true };
  });
  let rows = M.choices(f.store.data, f.work());
  assert.equal(rows.find(r => r.resource.id === other.id).reason, "filtered");
  assert.equal(rows.find(r => r.resource.id === hash).reason, "eligible");
  const rules = { ...f.work().rules, group: "", include: "1080p CHS", exclude: "hevc" };
  assert(M.matchesFilters(f.resource, rules));
  assert(!M.matchesFilters(other, rules));
  await f.store.update(d => {
    d.works["1"].rules = { ...rules, include: "不存在" };
  });
  await f.engine.reconcile();
  assert.equal(f.writes.length, 0);
  assert(f.engine.rows.every(r => r.status === "filtered"));
  await f.store.update(d => {
    d.works["1"].rules.enabled = false;
  });
  assert(M.choices(f.store.data, f.work()).every(r => r.reason === "filtered"));
  assert(f.work().rules.overrides[other.id].selected);
});

test("只补查指定作品，两个资源请求可并发，刷新不会覆盖已保存规则", async t => {
  const f = await fixture(t);
  await secondWork(f);
  const started = deferred(),
    gate = deferred(),
    urls = [];
  let active = 0,
    max = 0;
  f.plugin.nativeNetwork.request = async ({ url }) => {
    urls.push(url);
    max = Math.max(max, ++active);
    if (active === 2) started.resolve();
    await gate.promise;
    active--;
    return { status: 200, text: url };
  };
  f.plugin.parseDownloadDocument = url => {
    const id = /Bangumi\/(\d+)/.exec(url)[1],
      r = Object.values(f.store.data.resources).find(r => r.workId === id);
    return {
      querySelectorAll: () => [
        {
          querySelector: selector =>
            selector.includes("Download")
              ? { getAttribute: () => r.downloadUrl }
              : { textContent: r.title, getAttribute: () => r.episodePage }
        }
      ]
    };
  };
  const running = f.engine.discoverWorks(["1", "2"]);
  await started.promise;
  assert.equal(max, 2);
  gate.resolve();
  await running;
  assert.equal(urls.length, 2);
  assert(urls.every(url => /\/Home\/Bangumi\/[12]$/.test(url)));
  assert(f.work().rules.enabled);
  assert(f.store.data.works["2"].rules.enabled);
});

test("关闭自动补齐后仍可保存，已排队的变更不会在关闭期间启动新请求", async t => {
  const f = await fixture(t),
    gate = deferred(),
    started = deferred();
  let lookups = 0;
  f.engine.discover = async () => {
    started.resolve();
    await gate.promise;
  };
  f.engine.discoverWorks = async () => lookups++;
  f.engine.reconcile = async () => [];
  const running = f.engine.request({ quiet: true });
  await started.promise;
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, include: "新规则" });
  f.plugin.settings.autoDownloads = false;
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, include: "关闭期间保存" });
  gate.resolve();
  await assert.rejects(running, /已暂停/);
  assert.equal(f.work().rules.include, "关闭期间保存");
  assert.equal(lookups, 0);
  assert.equal(f.engine.running, null);
  assert.equal(f.writes.length, 0);
});

test("未开启或已忽略的作品也能检查完成文件和做种状态，检查不恢复或修改任务", async t => {
  const f = await fixture(t);
  await f.engine.reconcile();
  await fs.writeFile(path.join(f.tasks[0].save_path, "test.mkv"), "test");
  Object.assign(f.tasks[0], { progress: 1, state: "stoppedUP", ratio: 0.2 });
  f.files.get(hash)[0].progress = 1;
  await f.store.update(d => {
    d.works["1"].rules.enabled = false;
    d.works["1"].rules.overrides[hash] = { ignore: true };
    d.ledger[hash].phase = "complete";
  });
  f.plugin.settings.autoDownloads = false;
  f.writes.length = 0;
  const oldRead = f.client.json;
  f.client.json = async route =>
    route === "rss/rules" ? { "media-library-mikan": { enabled: true } } : oldRead(route);
  const other = await secondWork(f);
  f.engine.rows = [{ resource: other, status: "downloading" }];
  const ledger = JSON.stringify(f.store.data.ledger);
  const rows = await f.engine.request({ preview: true, quiet: true, workId: "1", discover: false });
  assert.equal(rows.length, 1);
  assert(rows[0].inspected);
  assert.equal(rows[0].status, "complete");
  assert.equal(rows[0].reason, "ignored");
  assert.equal(rows[0].task.state, "stoppedUP");
  assert.equal(f.engine.rows.length, 2);
  assert.equal(JSON.stringify(f.store.data.ledger), ledger);
  assert.deepEqual(f.writes, []);
  assert.equal(f.work().rules.enabled, false);
  await assert.rejects(f.engine.reconcile({ inspect: true }), /不能同时/);
});

test("仅保存设置不启动远端比对，刷新单部资源不读取私人RSS或遍历其他作品", async t => {
  const f = await fixture(t);
  await secondWork(f);
  let requests = 0;
  const request = f.engine.request.bind(f.engine);
  f.engine.request = () => {
    requests++;
  };
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, enabled: false }, { download: false });
  assert.equal(requests, 0);
  assert.equal(f.engine.pendingWorks.size, 0);
  f.engine.request = request;
  const scopes = [];
  f.engine.discover = async () => {
    throw new Error("不应刷新私人RSS");
  };
  f.engine.discoverWorks = async ids => scopes.push(ids);
  const rows = await f.engine.request({ workId: "1", preview: true });
  assert.deepEqual(scopes, [["1"]]);
  assert(rows.every(r => r.resource.workId === "1"));
  assert.deepEqual(f.writes, []);
  assert.equal(f.work().rules.enabled, false);
});

test("手动只读检查不推迟自动下载期限，检查期间到期后会尽快重新调度", async t => {
  const f = await fixture(t);
  f.engine.reconcile = async () => [];
  f.engine.schedule();
  const due = Date.now() + 5000;
  f.engine.nextRun = new Date(due).toISOString();
  await f.engine.request({ preview: true, quiet: true, workId: "1", discover: false });
  assert(Date.parse(f.engine.nextRun) <= due + 50, "检查把自动下载推迟到下个完整周期");
  f.engine.nextRun = new Date(Date.now() - 5000).toISOString();
  await f.engine.request({ preview: true, quiet: true, workId: "1", discover: false });
  assert(Date.parse(f.engine.nextRun) <= Date.now() + 1100);
  assert.deepEqual(f.writes, []);
});

function rssDocument(resource, publishedAt = "2026-10-23T16:00:00") {
  const item = {
    querySelector: name =>
      name === "enclosure"
        ? { getAttribute: () => resource.downloadUrl }
        : {
            title: { textContent: resource.title },
            link: { textContent: resource.episodePage },
            pubDate: { textContent: publishedAt }
          }[name]
  };
  return { querySelector: name => (name === "rss > channel" ? {} : null), querySelectorAll: () => [item] };
}
async function feedFixture(t) {
  const f = await fixture(t),
    url = "https://mikanani.me/RSS/MyBangumi?token=fixture-private",
    sourceHash = crypto.createHash("sha256").update(url).digest("hex");
  f.plugin.rssDownloads = { source: () => url };
  f.plugin.parseDownloadDocument = () => rssDocument(f.resource);
  await f.store.update(d => (d.sourceHash = sourceHash));
  return { ...f, url, sourceHash };
}

test("RSS无变化和304不重写资源目录，验证器与源地址隔离，不保存私人链接", async t => {
  const f = await feedFixture(t),
    requests = [];
  let count = 0;
  f.plugin.nativeNetwork.request = async options => {
    requests.push(options);
    return ++count === 1
      ? { status: 200, text: "feed", headers: { etag: '"v1"' } }
      : { status: 304, headers: { etag: '"v1"' } };
  };
  await f.engine.discover(undefined, { fast: true });
  const raw = f.store.raw;
  assert(f.store.data.resources[hash].publishedAt);
  assert.equal(f.engine.feedChanged.length, 1);
  await f.engine.discover(undefined, { fast: true });
  assert.equal(f.store.raw, raw);
  assert.equal(f.engine.feedChanged.length, 0);
  assert.equal(requests[1].headers["If-None-Match"], '"v1"');
  assert(requests.every(r => r.url === f.url));
  const cache = await fs.readFile(f.engine.poll.file, "utf8");
  assert(!cache.includes("fixture-private") && !cache.includes("https://"));
  assert.equal(f.writes.length, 0);
});

test("服务器退避跨重启保留，退避期间不请求源站或提交种子下载", async t => {
  const f = await feedFixture(t);
  let requests = 0;
  f.plugin.nativeNetwork.request = async () => {
    requests++;
    return { status: 429, headers: { "retry-after": "120" } };
  };
  await f.engine.discover(undefined, { fast: true });
  assert(f.engine.poll.data.retryUntil > Date.now() + 110000);
  assert.equal(requests, 1);
  const next = new DownloadEngine(f.plugin, { store: new M.Store(f.store.file), sleep: async () => {} });
  t.after(() => next.dispose());
  await next.load();
  await next.discover(undefined, { fast: true });
  assert.equal(requests, 1);
  assert(next.warning);
  await assert.rejects(next.add({}, f.client, f.work(), JSON.stringify(f.work().rules)), /等待重试/);
  assert.equal(f.writes.length, 0);
  next.poll.data.lastSuccessAt = Date.now();
  assert.equal(next.sourceNextAt(), next.poll.data.retryUntil, "失败重试不等待上次成功后的完整常规周期");
});

test("304缓存缺少资源时重新完整读取，不把丢失目录误认为没有更新", async t => {
  const f = await feedFixture(t);
  f.engine.poll.reset(f.sourceHash);
  Object.assign(f.engine.poll.data, { etag: '"old"', itemIds: ["b".repeat(40)] });
  let calls = 0;
  f.plugin.nativeNetwork.request = async () =>
    ++calls === 1 ? { status: 304, headers: {} } : { status: 200, text: "full", headers: { etag: '"new"' } };
  await f.engine.discover(undefined, { fast: true });
  assert.equal(calls, 2);
  assert.deepEqual(f.engine.poll.data.itemIds, [hash]);
  assert.equal(f.engine.poll.data.etag, '"new"');
});

test("高频检查只处理新资源，不逐部读取作品网页，常规更新先提交新资源", async t => {
  const f = await fixture(t),
    steps = [];
  f.engine.discover = async () => {
    f.engine.feedChanged = [hash];
    f.engine.discoveryRemoteAvailable = true;
  };
  f.engine.discoverWorks = async () => steps.push("history");
  f.engine.reconcile = async options => {
    steps.push(options.resourceIds?.length ? "new" : "all");
    return [];
  };
  await f.engine.request({ quiet: true, fast: true });
  assert.deepEqual(steps, ["new"]);
  steps.length = 0;
  await f.engine.request({ quiet: true });
  assert.deepEqual(steps, ["new", "history", "all"]);
});

test("RSS独立时钟在发布窗口入口提前唤醒，不被任务检查或失败重试推迟", async t => {
  const f = await fixture(t),
    dates = ["2026-10-09T16:00:00+08:00", "2026-10-16T16:03:00+08:00", "2026-10-23T15:58:00+08:00"];
  await f.store.update(d => {
    d.resources[hash].publishedAt = new Date(dates[0]).toISOString();
    for (let i = 1; i < 3; i++) {
      const r = M.resource({
        title: `[Group] 测试动画 - 0${i + 1} [1080P]`,
        downloadUrl: `https://mikanani.me/Download/${String(i).repeat(40)}.torrent`,
        workId: "1",
        workName: f.work().name,
        publishedAt: dates[i]
      });
      M.merge(d, [r], f.root);
    }
  });
  const last = Date.parse("2026-10-30T15:35:00+08:00"),
    now = Date.parse("2026-10-30T15:40:00+08:00");
  f.engine.poll.data.lastSuccessAt = last;
  const wake = f.engine.sourceNextAt(now);
  assert(wake < Date.parse("2026-10-30T15:50:00+08:00"));
  const inWindow = Date.parse("2026-10-30T15:50:00+08:00");
  f.engine.poll.data.lastSuccessAt = inWindow;
  const next = f.engine.sourceNextAt(inWindow);
  assert.equal(next, inWindow + 60000);
  f.engine.poll.data.lastSweepAt = inWindow + 10000;
  assert.equal(f.engine.sourceNextAt(inWindow), next);
  f.engine.poll.data.retryUntil = inWindow + 120000;
  assert.equal(f.engine.sourceNextAt(inWindow), inWindow + 120000);
});

test("下载目录名称按 Windows 规则逐条校验，不替换字符", () => {
  const cases = [
    ["[喵萌奶茶屋&LoliHouse] 冰之城墙 第二季", ""],
    ["[喵萌奶茶屋&LoliHouse] 乱马1/2 第三季", "/"],
    ["[G] 乱马1\\2", "\\"],
    ["[G] 标题: 副标题", "Windows 不允许"],
    ["[G] 标题?", "Windows 不允许"],
    ["[G] a\u0001b", "控制字符"],
    ["CON", "保留名称"],
    ["lpt1.mkv", "保留名称"],
    ["[G] 结尾点.", "以点或空格结尾"],
    [" [G] 开头空格", "首尾有空白"],
    ["a".repeat(121), "超过 120"],
    ["a".repeat(120), ""]
  ];
  for (const [name, expected] of cases) {
    const issue = M.folderIssue(name);
    if (expected) assert.match(issue, new RegExp(expected.replace(/[\\/?]/g, "\\$&")), name);
    else assert.equal(issue, "", name);
  }
});

test("自动名称为 [字幕组] Bangumi中文名，发布组、条目或中文名缺失时转待命名", () => {
  const root = path.resolve("/library/Downloads");
  const work = (extra = {}) => ({ id: "9", name: "蜜柑標題 Mixed", rules: { group: "喵萌奶茶屋&LoliHouse", bangumiId: 411974, ...extra } });
  assert.deepEqual(M.autoFolder(work(), { title: "冰之城墙 第二季", root, works: {} }), { name: "[喵萌奶茶屋&LoliHouse] 冰之城墙 第二季", issue: "" });
  assert.match(M.autoFolder(work(), { title: "乱马1/2 第三季", root, works: {} }).issue, /“\/”/);
  assert.equal(M.autoFolder(work({ group: "" }), { title: "冰菓", root, works: {} }).issue, "请先选定发布组");
  assert.equal(M.autoFolder(work({ bangumiId: undefined }), { title: "冰菓", root, works: {} }).issue, "尚未识别对应的 Bangumi 条目");
  assert.equal(M.autoFolder(work(), { title: "", root, works: {} }).issue, "未取得 Bangumi 中文名");
  const other = (rules, name = "另一部") => ({ "2": { id: "2", name, rules: { folderSource: "confirmed", ...rules } } });
  const target = path.join(root, "[喵萌奶茶屋&LoliHouse] 冰菓");
  assert.match(M.autoFolder(work(), { title: "冰菓", root, works: other({ folder: target.toUpperCase().replace(root.toUpperCase(), root) }) }).issue, /与“另一部”的下载目录重名/);
  assert.match(M.autoFolder(work(), { title: "冰菓", root, works: other({ folder: path.join(root, "[喵萌奶茶屋&LoliHouse] 冰菓".normalize("NFD")) }) }).issue, /重名/);
  assert.equal(M.autoFolder(work(), { title: "冰菓", root, works: other({ folder: target, bangumiId: 411974, group: "喵萌奶茶屋&LoliHouse" }) }).issue, "");
  assert.match(M.autoFolder(work(), { title: "冰菓", root, works: other({ folder: target, bangumiId: 411974, group: "LoliHouse" }) }).issue, /重名/);
  assert.equal(M.autoFolder(work(), { title: "冰菓", root, works: other({ folder: target, folderSource: "pending" }) }).issue, "");
  assert.throws(() => M.namedFolder(work(), "[G] 乱马1/2", { root, works: {} }), /文件夹名称含有“\/”/);
  assert.equal(M.namedFolder(work(), "[G] 乱马½ 第三季", { root, works: {} }), path.join(root, "[G] 乱马½ 第三季"));
});

test("蜜柑番组页只认 Bangumi 条目链接；草稿保存不覆盖引擎维护的目录字段", () => {
  const doc = hrefs => ({ querySelectorAll: () => hrefs.map(href => ({ getAttribute: () => href })) });
  assert.equal(M.parseBangumiId(doc(["https://mikanani.me/Home/Bangumi/3310", "https://bgm.tv/subject/411974"])), 411974);
  assert.equal(M.parseBangumiId(doc(["https://bangumi.tv/subject/12/"])), 12);
  assert.equal(M.parseBangumiId(doc(["https://evil.test/bgm.tv/subject/1", "https://bgm.tv/subject/1/ep"])), null);
  const stored = { enabled: true, folder: "/a/[G] 自动", folderSource: "auto", bangumiId: 7, group: "G" };
  const stale = { enabled: true, folder: "/a/旧", folderSource: "pending", folderIssue: "旧原因", group: "G2" };
  assert.deepEqual(M.mergeFolderFields(stale, stored), { enabled: true, folder: "/a/[G] 自动", folderSource: "auto", bangumiId: 7, group: "G2" });
  assert.deepEqual(M.mergeFolderFields({ ...stale, folderSource: "custom", folder: "/b/手写" }, stored),
    { enabled: true, folder: "/b/手写", folderSource: "custom", bangumiId: 7, group: "G2" });
  assert.deepEqual(M.mergeFolderFields({ enabled: false, folder: "/c" }, { enabled: false, folder: "/c" }), { enabled: false, folder: "/c" });
  assert.equal(JSON.stringify(M.userRules(stale)), JSON.stringify(M.userRules({ ...stale, folder: "/x", folderSource: "auto", bangumiId: 1, folderIssue: undefined })));
});

test("新作品默认待命名不下载；识别后自动命名，确认前取消不保存，确认后补齐且目录固定", async t => {
  const f = await fixture(t);
  await f.store.update(d => {
    const fresh = M.defaults({ id: "1", name: "测试动画" }, f.root, "Group");
    d.works["1"].rules = { ...fresh, enabled: true, group: "Group" };
  });
  assert.equal(f.work().rules.folderSource, "pending");
  await f.engine.reconcile();
  assert.equal(f.engine.rows[0].status, "naming");
  assert.equal(f.writes.length, 0);
  const titles = [];
  f.plugin.bangumiChineseName = async id => { titles.push(id); return "乱马1/2 第三季"; };
  await f.store.update(d => { d.works["1"].rules.bangumiId = 411974; });
  await f.engine.resolveFolders(["1"]);
  assert.equal(f.work().rules.folderSource, "pending");
  assert.match(f.work().rules.folderIssue, /“\/”/);
  await f.engine.reconcile();
  assert.equal(f.writes.length, 0, "待命名的作品不应添加任务");
  await assert.rejects(f.engine.confirmFolder("1", "[Group] 乱马1/2 第三季"), /含有“\/”/);
  assert.equal(f.work().rules.folderSource, "pending");
  const restarted = new M.Store(f.store.file);
  await restarted.load();
  assert.equal(restarted.data.works["1"].rules.folderSource, "pending", "重启后仍保持待命名");
  await f.engine.confirmFolder("1", "[Group] 乱马½ 第三季");
  assert.equal(f.work().rules.folderSource, "confirmed");
  assert.equal(f.work().rules.folder, path.join(f.engine.root, "[Group] 乱马½ 第三季"));
  await f.engine.reconcile();
  assert.equal(f.tasks[0].save_path, path.join(f.engine.root, "[Group] 乱马½ 第三季"));
  f.plugin.bangumiChineseName = async () => "别的名字";
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, group: "Group" }, { download: false });
  assert.equal(f.work().rules.folder, path.join(f.engine.root, "[Group] 乱马½ 第三季"), "已确认目录不随规则变化");
  assert.deepEqual(titles, [411974]);
});

test("自动命名随发布组变化，第一次添加任务后固定为已确认", async t => {
  const f = await fixture(t);
  f.plugin.bangumiChineseName = async () => "冰之城墙 第二季";
  await f.store.update(d => {
    d.works["1"].rules = { ...d.works["1"].rules, folderSource: "pending", bangumiId: 5, group: "Group" };
  });
  await f.engine.resolveFolders(["1"]);
  assert.equal(f.work().rules.folderSource, "auto");
  assert.equal(f.work().rules.folder, path.join(f.engine.root, "[Group] 冰之城墙 第二季"));
  assert.equal(f.work().rules.folderIssue, undefined);
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, group: "" }, { download: false });
  assert.equal(f.work().rules.folderSource, "pending");
  assert.equal(f.work().rules.folderIssue, "请先选定发布组");
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, group: "Group" }, { download: false });
  assert.equal(f.work().rules.folderSource, "auto");
  await f.engine.reconcile();
  assert.equal(f.tasks[0].save_path, path.join(f.engine.root, "[Group] 冰之城墙 第二季"));
  await f.engine.resolveFolders(["1"]);
  assert.equal(f.work().rules.folderSource, "confirmed");
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, group: "" }, { download: false });
  assert.equal(f.work().rules.folder, path.join(f.engine.root, "[Group] 冰之城墙 第二季"));
});

test("旧作品缺少目录状态时按自定义处理，保存与解析都不改目录", async t => {
  const f = await fixture(t), custom = path.join(f.root, "Downloads", "乱马1", "2 第三季");
  await f.store.update(d => {
    d.works["1"].rules.folder = custom;
    delete d.works["1"].rules.folderSource;
  });
  f.plugin.bangumiChineseName = async () => { throw new Error("不应请求"); };
  await f.engine.resolveFolders(["1"]);
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, include: "1080" }, { download: false });
  assert.equal(f.work().rules.folder, custom);
  assert.equal(f.work().rules.folderSource, undefined);
});

test("取中文名期间规则被保存时放弃旧结果；请求失败保持原状态，不当作没有中文名", async t => {
  const f = await fixture(t);
  await f.store.update(d => {
    d.works["1"].rules = { ...d.works["1"].rules, folderSource: "auto", bangumiId: 5, group: "Group", folder: path.join(f.engine.root, "[Group] 旧名") };
  });
  let release;
  f.plugin.bangumiChineseName = () => new Promise(r => { release = r; });
  const slow = f.engine.resolveFolders(["1"]);
  await new Promise(r => setTimeout(r, 5));
  await f.store.update(d => { d.works["1"].rules.group = "Other"; d.works["1"].rules.folder = path.join(f.engine.root, "[Other] 新名"); });
  release("冰菓");
  await slow;
  assert.equal(f.work().rules.folder, path.join(f.engine.root, "[Other] 新名"), "旧的计算结果覆盖了新规则");
  f.engine.titles.clear();
  f.plugin.bangumiChineseName = async () => { throw new Error("限流"); };
  await f.engine.resolveFolders(["1"]);
  assert.equal(f.work().rules.folderSource, "auto", "请求失败不应转为待命名");
  assert.equal(f.engine.titles.has(5), false, "失败结果不应缓存");
});

test("保存尚未识别条目的新作品时立即读取番组页并自动命名", async t => {
  const f = await fixture(t), lookups = [];
  await f.store.update(d => {
    d.works["1"].rules = { ...M.defaults({ id: "1", name: "测试动画" }, f.root, "Group"), group: "Group" };
  });
  f.engine.discoverWorks = async ids => {
    lookups.push(ids);
    await f.store.update(d => { d.works["1"].rules.bangumiId = 77; });
    await f.engine.resolveFolders(ids);
  };
  f.plugin.bangumiChineseName = async () => "测试动画中文名";
  await f.engine.saveRules("1", "测试动画", { ...f.work().rules, enabled: true }, { download: false });
  assert.deepEqual(lookups, [["1"]]);
  assert.equal(f.work().rules.folderSource, "auto");
  assert.equal(f.work().rules.folder, path.join(f.engine.root, "[Group] 测试动画中文名"));
});

test("自定义路径与其他作品目录撞名时拒绝保存，目录未改时不拦截", async t => {
  const f = await fixture(t), taken = path.join(f.engine.root, "[Group] 已有");
  await f.store.update(d => {
    d.works["2"] = { id: "2", name: "另一部", rules: { ...d.works["1"].rules, folderSource: "confirmed", folder: taken, bangumiId: 9 } };
  });
  await assert.rejects(f.engine.saveRules("1", f.work().name, { ...f.work().rules, folder: taken.toUpperCase().replace(f.engine.root.toUpperCase(), f.engine.root) }, { download: false }), /与“另一部”的下载目录重名/);
  await f.engine.saveRules("1", f.work().name, { ...f.work().rules, include: "1080" }, { download: false });
  assert.equal(f.work().rules.include, "1080");
});

test("RSS 连接失败后可从国内入口读取公开作品与种子，下载时传入已核对的文件", async t => {
  const f = await feedFixture(t), requests = [];
  f.plugin.nativeNetwork.request = async () => ({ failure: { phase: "connect", code: "TIMEOUT" } });
  f.plugin.nativeNetwork.mikanPublic = async (pathname, binary) => {
    requests.push(pathname);
    return binary ? { status: 200, base64: torrent.toString("base64") } : { status: 200, text: "page" };
  };
  await f.engine.discover(undefined, { fast: true });
  assert.equal(f.engine.discoveryRemoteAvailable, true);
  assert.deepEqual(requests, []);
  f.plugin.parseDownloadDocument = text => text;
  assert.equal(await f.engine.text(M.publicUrl("/Home/Bangumi/1", "work")), "page");
  await f.engine.reconcile({ apply: true });
  assert.deepEqual(requests, ["/Home/Bangumi/1", "/Download/" + hash + ".torrent"]);
  const add = f.writes.find(w => w.route === "torrents/add");
  assert.deepEqual(add.params.torrents, torrent);
  assert.equal(add.params.urls, undefined);
});

test("qBittorrent 种子表单保留二进制和任务参数", async () => {
  const { QbitClient } = require("../core");
  let sent;
  const client = new QbitClient("http://localhost:8080", "", "", async options => {
    sent = options;
    return { status: 200, text: "Ok." };
  });
  const bytes = Buffer.from([0, 255, 10, 13, 128]);
  await client.request("torrents/add", { torrents: bytes, stopped: "true", savepath: "测试目录" });
  const form = await new Response(sent.body, { headers: sent.headers }).formData();
  assert.deepEqual(Buffer.from(await form.get("torrents").arrayBuffer()), bytes);
  assert.equal(form.get("stopped"), "true");
  assert.equal(form.get("savepath"), "测试目录");
});
