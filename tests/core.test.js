"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const {
  transport, pageAll, BangumiClient, snapshot, watchedIds, planSync, hasWrites,
  safeName, savePath, makeRule, collectFeeds, QbitClient, planImmediateAction, mediaInfo
} = require("../core");

const response = (value, status = 200) => ({ status, headers: {}, text: JSON.stringify(value) });
const base = () => ({ status: "在看", score: 7, episodes: { 11: 2, 12: 0, 13: 3 } });
const local = () => ({ status: "在看", score: 7, watched_episode_ids: [11] });
const note = () => ({
  bgm_id: 42, title: "示例动画", rss_enabled: true,
  rss_feeds: ["https://example.org/anime.xml"], rss_include: "*Group*Anime*1080p*",
  rss_exclude: "*720p*", rss_regex: false, download_folder: "Anime (42)"
});

test("远端进度变化只拉取，不产生回写", () => {
  const remote = base(); remote.episodes[12] = 2;
  const plan = planSync(local(), base(), remote);
  assert.equal(hasWrites(plan), false);
  assert.deepEqual(watchedIds(plan.merged.episodes), [11, 12]);
});

test("按剧集 ID 回写，保留未操作的抛弃状态", () => {
  const value = local(); value.watched_episode_ids = [11, 12];
  const plan = planSync(value, base(), base());
  assert.deepEqual(plan.episodeChanges, [{ id: 12, type: 2 }]);
  assert.equal(plan.merged.episodes[13], 3);
  assert.equal("ep_status" in plan.patch, false);
});

test("取消已看只作用于该集", () => {
  const value = local(); value.watched_episode_ids = [];
  assert.deepEqual(planSync(value, base(), base()).episodeChanges, [{ id: 11, type: 0 }]);
});

test("本地评分与远端观看状态分别修改时合并", () => {
  const value = local(); value.score = 9;
  const remote = base(); remote.status = "已看";
  const plan = planSync(value, base(), remote);
  assert.deepEqual(plan.patch, { rate: 9 });
  assert.equal(plan.merged.status, "已看");
  assert.equal(plan.conflicts.length, 0);
});

test("同一字段两端不同修改报告冲突", () => {
  const value = local(); value.score = 9;
  const remote = base(); remote.score = 8;
  assert.deepEqual(planSync(value, base(), remote).conflicts, [{ field: "score", local: 9, remote: 8, base: 7 }]);
});

test("同一字段改成相同值无需再次回写", () => {
  const value = local(); value.score = 9;
  const remote = base(); remote.score = 9;
  assert.equal(hasWrites(planSync(value, base(), remote)), false);
});

test("本地标已看与远端改抛弃发生冲突", () => {
  const value = local(); value.watched_episode_ids.push(12);
  const remote = base(); remote.episodes[12] = 3;
  assert.equal(planSync(value, base(), remote).conflicts[0].field, "剧集 12");
});

test("拒绝未同步的剧集 ID 与非法评分", () => {
  assert.throws(() => planSync({ ...local(), watched_episode_ids: [999] }, base(), base()), /未同步过/);
  assert.throws(() => planSync({ ...local(), score: 11 }, base(), base()), /score/);
  assert.throws(() => planSync({ ...local(), status: "看完啦" }, base(), base()), /status/);
});

test("首次同步只建立远端基线", () => {
  assert.equal(hasWrites(planSync({}, undefined, base())), false);
  assert.equal(snapshot({ type: 3, rate: 0 }).status, "在看");
});

test("收藏读取包含全部类型，分页不会附加动画过滤", async () => {
  const urls = [];
  const client = new BangumiClient("alice", "fake", async req => {
    urls.push(req.url);
    return response({ total: 5, data: [1, 2, 3, 4, 6].map(type => ({ subject_id: type, subject_type: type })) });
  });
  assert.equal((await client.collections()).length, 5);
  assert.equal(new URL(urls[0]).searchParams.has("subject_type"), false);
});

test("各类型快照使用对应状态，书籍保存话数与卷数", () => {
  for (const [type, status] of [[1, "在读"], [2, "在看"], [3, "在听"], [4, "在玩"], [6, "在看"]]) {
    const snap = snapshot({ type: 3, subject_type: type, rate: 0, ep_status: 3, vol_status: 1 });
    assert.equal(snap.status, status);
    assert.equal(snap.chapters_read, type === 1 ? 3 : undefined);
  }
  assert.throws(() => mediaInfo(99), /未知/);
  assert.throws(() => snapshot({ subject_type: 1, type: 3, rate: 0, ep_status: -1, vol_status: 0 }), /书籍进度无效/);
});

test("书籍计数按字段合并并检测冲突，支持清零", () => {
  const b = snapshot({ subject_type: 1, type: 3, rate: 7, ep_status: 10, vol_status: 2 });
  const plan = planSync({ ...b, chapters_read: 0 }, b, { ...b, volumes_read: 3 });
  assert.deepEqual(plan.patch, { ep_status: 0 });
  assert.equal(plan.merged.volumes_read, 3);
  assert.equal(planSync({ ...b, chapters_read: 11 }, b, { ...b, chapters_read: 12 }).conflicts[0].field, "chapters_read");
  for (const value of [-1, 1.5, "4", NaN, Infinity, 4294967296]) {
    assert.throws(() => planSync({ ...b, volumes_read: value }, b, b), /volumes_read/);
  }
});

test("书籍即时修改限制字段、范围和媒体类型，并支持幂等", () => {
  const b = snapshot({ subject_type: 1, type: 3, rate: 7, ep_status: 10, vol_status: 2 });
  assert.deepEqual(planImmediateAction(b, { kind: "book", field: "volumes_read", value: 3 }, 2).patch, { vol_status: 3 });
  assert.equal(hasWrites(planImmediateAction(b, { kind: "book", field: "chapters_read", value: 10 }, 9)), false);
  assert.throws(() => planImmediateAction(base(), { kind: "book", field: "chapters_read", value: 1 }, 0), /书籍进度/);
  assert.throws(() => planImmediateAction(b, { kind: "book", field: "score", value: 1 }, 7), /书籍进度/);
  assert.throws(() => planImmediateAction(b, { kind: "book", field: "chapters_read", value: 11 }, 9), /已经变化/);
});

test("即时状态操作覆盖全部五种收藏类型，拒绝不支持的取消收藏", () => {
  for (const [label, type] of [["想看", 1], ["已看", 2], ["在看", 3], ["搁置", 4], ["抛弃", 5]]) {
    const plan = planImmediateAction(base(), { kind: "status", value: label }, "在看");
    assert.deepEqual(plan.patch, type === 3 ? {} : { type });
    assert.deepEqual(plan.episodeChanges, []);
  }
  assert.throws(() => planImmediateAction(base(), { kind: "status", value: "取消收藏" }, "在看"), /有效/);
});

test("即时剧集操作拒绝条目之外的 ID 和非法状态", () => {
  assert.throws(() => planImmediateAction(base(), { kind: "episode", id: 999, value: 2 }, 0), /剧集信息/);
  assert.throws(() => planImmediateAction(base(), { kind: "episode", id: 12, value: 5 }, 0), /剧集信息/);
});

test("分页完整拉取", async () => {
  const offsets = [];
  const rows = await pageAll(async offset => {
    offsets.push(offset);
    return { total: 3, data: offset === 0 ? [{ id: 1 }, { id: 2 }] : [{ id: 3 }] };
  }, row => row.id);
  assert.deepEqual(offsets, [0, 2]);
  assert.equal(rows.length, 3);
});

test("重复条目和不完整分页失败，不返回部分结果", async () => {
  await assert.rejects(pageAll(async () => ({ total: 4, data: [{ id: 1 }] }), r => r.id), /重复/);
  await assert.rejects(pageAll(async () => ({ total: 4, data: [] }), r => r.id), /分页中断/);
});

test("Bangumi 账号校验阻止 Token 写错账号", async () => {
  const client = new BangumiClient("alice", "test-secret", async () => response({ id: 1, username: "bob" }));
  await assert.rejects(client.verifyIdentity(), /用户名不一致/);
});

test("Bangumi 写入真实章节协议，单批最多 100", async () => {
  const requests = [];
  const client = new BangumiClient("alice", "test-secret", async req => {
    requests.push(req); return { status: 204, headers: {}, text: "" };
  });
  await client.write(42, {
    patch: { type: 3, rate: 8 },
    episodeChanges: Array.from({ length: 101 }, (_, i) => ({ id: i + 1, type: 2 }))
  });
  assert.equal(requests.length, 3);
  assert.equal(JSON.parse(requests[0].body).episode_id.length, 100);
  assert.equal(JSON.parse(requests[1].body).episode_id.length, 1);
  assert.deepEqual(JSON.parse(requests[2].body), { type: 3, rate: 8 });
  assert.match(requests[0].url, /\/collections\/42\/episodes$/);
  assert.ok(requests.every(r => r.method === "PATCH"));
});

test("取消章节通过真实客户端序列化 type 0，保留其他章节且不调用时光胶囊接口", async () => {
  const states = new Map([[11, 2], [12, 2]]), webStates = new Map(states), requests = [];
  const client = new BangumiClient("alice", "test-secret", async req => {
    requests.push(req);
    if (req.method === "PATCH") {
      assert.match(req.url, /\/collections\/42\/episodes$/);
      const body = JSON.parse(req.body);
      assert.deepEqual(body, { episode_id: [12], type: 0 });
      for (const id of body.episode_id) states.delete(id);
      return { status: 204, headers: {}, text: "" };
    }
    if (req.method === "POST") {
      assert.equal(states.has(12), false);
      assert.equal(webStates.get(12), 2);
      assert.equal(req.url, "https://api.bgm.tv/ep/12/status/remove");
      assert.equal(req.body, "");
      webStates.delete(12);
      return response({ code: 200, error: "OK" });
    }
    return response({ total: 2, data: [11, 12].map(id => ({ episode: { id }, type: states.get(id) ?? 0 })) });
  });
  await client.write(42, { patch: {}, episodeChanges: [{ id: 12, type: 0 }] });
  const episodes = await client.episodes(42);
  assert.equal(episodes.find(row => row.episode.id === 12).type, 0);
  assert.equal(episodes.find(row => row.episode.id === 11).type, 2);
  assert.deepEqual([...webStates], [[11, 2]]);
  assert.equal(requests.length, 3);
  assert.equal(requests.filter(req => req.method !== "GET").length, 2);
  assert.equal(requests.some(req => /timeline/.test(req.url)), false);
});

test("网页兼容撤销失败时报告 API 已接受，不重试或继续写入其他属性", async () => {
  for (const legacyResponse of [response({ error: "private response test-secret" }, 503), response({ code: 401, error: "test-secret" })]) {
    const requests = [];
    const client = new BangumiClient("alice", "test-secret", async req => {
      requests.push(req);
      return req.method === "POST" ? legacyResponse : { status: 204, text: "" };
    });
    await assert.rejects(client.write(42, { patch: { rate: 9 }, episodeChanges: [{ id: 12, type: 0 }] }),
      e => /API 已接受章节撤销.*网页进度同步未完成/.test(e.message) && !/private|test-secret/.test(e.message));
    assert.equal(requests.length, 2);
    assert.match(requests[1].url, /\/ep\/12\/status\/remove$/);
    assert.equal(requests.some(req => /\/collections\/42$/.test(req.url)), false);
  }
});

test("目录处理支持 NAS、Docker、Windows 和 UNC", () => {
  assert.equal(savePath("/downloads/Anime/", "作品 (42)"), "/downloads/Anime/作品 (42)");
  assert.equal(savePath("D:\\Anime\\", "作品 (42)"), "D:\\Anime\\作品 (42)");
  assert.equal(savePath("\\\\nas\\Anime", "作品 (42)"), "\\\\nas\\Anime\\作品 (42)");
  assert.equal(savePath("/", "Anime"), "/Anime");
  for (const folder of ["..", "../escape", "a/b", "a\\b", "x."]) {
    assert.throws(() => savePath("/downloads", folder));
  }
  assert.throws(() => savePath("~/Anime", "test"), /绝对路径/);
  assert.throws(() => savePath("D:\\Anime", "CON"), /保留名称/);
  assert.equal(safeName("A/B: Test?"), "A B  Test");
});

test("RSS 禁止空匹配、万能匹配、无效协议和非法正则", () => {
  assert.throws(() => makeRule({ ...note(), rss_include: "" }, "/data"), /关键词/);
  assert.throws(() => makeRule({ ...note(), rss_include: "*" }, "/data"), /关键词/);
  assert.throws(() => makeRule({ ...note(), rss_feeds: ["file:///secret"] }, "/data"), /协议/);
  assert.throws(() => makeRule({ ...note(), rss_regex: true, rss_include: "[" }, "/data"), /正则/);
  assert.throws(() => makeRule({ ...note(), rss_regex: true, rss_include: ".*", rss_exclude: "" }, "/data"), /空字符串/);
});

test("RSS 规则保留历史且新旧版本保存路径一致", () => {
  const previous = { previouslyMatchedEpisodes: ["1x01"], lastMatch: "yesterday", torrentParams: { tags: ["custom"] } };
  const rule = makeRule(note(), "/data/Anime", previous);
  assert.deepEqual(rule.previouslyMatchedEpisodes, ["1x01"]);
  assert.equal(rule.lastMatch, "yesterday");
  assert.equal(rule.savePath, "/data/Anime/Anime (42)");
  assert.equal(rule.torrentParams.save_path, rule.savePath);
  assert.equal(rule.torrentParams.use_auto_tmm, false);
  assert.deepEqual(rule.torrentParams.tags, ["custom"]);
});

test("停用规则不删除任务和匹配历史", () => {
  const previous = makeRule(note(), "/data");
  const disabled = makeRule({ ...note(), rss_enabled: false }, "", previous);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.savePath, previous.savePath);
});

test("嵌套 RSS 文件夹去重", () => {
  assert.deepEqual([...collectFeeds({ a: { b: { url: "https://example.org/rss" } }, c: { url: "https://example.org/rss" } })], ["https://example.org/rss"]);
});

test("qBittorrent 登录、预览、幂等应用与历史保留", async () => {
  const calls = [], rules = {
    unrelated: { enabled: true },
    "media-library-42": { ...makeRule(note(), "/old"), previouslyMatchedEpisodes: ["1"] }
  };
  const feeds = {};
  const prefs = { rss_processing_enabled: false, rss_auto_downloading_enabled: false };
  const client = new QbitClient("http://localhost:8080/qbit", "admin", "test-password", async req => {
    calls.push(req);
    const endpoint = req.url.split("/api/v2/")[1], form = new URLSearchParams(req.body);
    if (endpoint === "auth/login") return { status: 200, headers: { "set-cookie": ["SID=test-session; HttpOnly"] }, text: "Ok." };
    assert.equal(req.headers.Cookie, "SID=test-session");
    assert.equal(req.headers.Origin, "http://localhost:8080");
    if (endpoint === "app/version") return { status: 200, headers: {}, text: "v5.1.0" };
    if (endpoint === "rss/rules") return response(rules);
    if (endpoint === "rss/items") return response(feeds);
    if (endpoint === "app/preferences") return response(prefs);
    if (endpoint === "rss/addFeed") feeds[form.get("url")] = { url: form.get("url") };
    if (endpoint === "rss/setRule") rules[form.get("ruleName")] = JSON.parse(form.get("ruleDef"));
    if (endpoint === "app/setPreferences") Object.assign(prefs, JSON.parse(form.get("json")));
    return { status: 200, headers: {}, text: "" };
  });
  await client.login();
  const plan = await client.preview([note()], "/data", "media-library-");
  assert.equal(plan.otherEnabledRules, 1);
  rules["media-library-42"].previouslyMatchedEpisodes.push("2");
  await client.apply(plan, "media-library-");
  const second = await client.preview([note()], "/data", "media-library-");
  await client.apply(second, "media-library-");
  assert.deepEqual(rules["media-library-42"].previouslyMatchedEpisodes, ["1", "2"]);
  assert.equal(calls.filter(r => r.url.endsWith("rss/addFeed")).length, 1);
  assert.equal(calls.filter(r => r.url.endsWith("app/setPreferences")).length, 1);
  assert.deepEqual(rules.unrelated, { enabled: true });
  assert.equal(calls.some(r => /remove|delete|shutdown/.test(r.url)), false);
});

test("qBittorrent 拒绝错误登录和重复动画 ID", async () => {
  const bad = new QbitClient("http://localhost", "x", "y", async () => ({ status: 200, headers: {}, text: "Fails." }));
  await assert.rejects(bad.login(), /登录失败/);
  const client = new QbitClient("http://localhost", "", "", async () => response({}));
  await assert.rejects(client.preview([note(), note()], "/data", "media-library-"), /重复/);
});

test("qBittorrent 5.2 空登录响应通过新版 Cookie 与受保护接口确认", async () => {
  const calls = [];
  const client = new QbitClient("http://localhost:18080", "admin", "fake-password", async req => {
    calls.push(req);
    if (req.url.endsWith("auth/login")) {
      return { status: 204, headers: { "set-cookie": ["QBT_SID_18080=new-session; HttpOnly"] }, text: "" };
    }
    assert.equal(req.headers.Cookie, "QBT_SID_18080=new-session");
    return { status: 200, headers: {}, text: "v5.2.3" };
  });
  assert.equal(await client.login(), "v5.2.3");
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /\/app\/version$/);
});

test("新版会话贯穿真实 HTTP 登录、版本、偏好与 RSS 请求，并接受 Cookie 更新", async t => {
  const sessionName = "QBT_SID_8080";
  let expected = "first-session";
  const requests = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on("data", part => parts.push(part));
    req.on("end", () => {
      requests.push(req.url);
      if (req.url === "/api/v2/auth/login") {
        const form = new URLSearchParams(Buffer.concat(parts).toString());
        if (form.get("username") !== "admin" || form.get("password") !== "fake-password") {
          res.writeHead(401); res.end(); return;
        }
        res.writeHead(204, { "Set-Cookie": [
          "unrelated=ignored; Path=/",
          `${sessionName}=${expected}; Path=/; HttpOnly; SameSite=Strict; Expires=Wed, 21 Oct 2026 07:28:00 GMT`
        ] });
        res.end(); return;
      }
      if (req.headers.cookie !== `${sessionName}=${expected}`) {
        res.writeHead(403); res.end("Forbidden"); return;
      }
      if (req.url === "/api/v2/app/version") {
        expected = "renewed-session";
        res.writeHead(200, { "Set-Cookie": `${sessionName}=${expected}; Path=/; HttpOnly` });
        res.end("v5.2.3"); return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(req.url.endsWith("app/preferences") ? {
        save_path: "/data/Anime", rss_processing_enabled: true, rss_auto_downloading_enabled: true
      } : {}));
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = new QbitClient(`http://127.0.0.1:${server.address().port}`, "admin", "fake-password");
  assert.equal(await client.login(), "v5.2.3");
  const preview = await client.preview([note()], "/data/Anime", "media-library-");
  assert.equal(preview.rows.length, 1);
  assert.equal(preview.enableRss, false);
  assert.equal(requests.includes("/api/v2/rss/items"), true);
  assert.equal(requests.includes("/api/v2/rss/rules"), true);
  assert.equal(requests.includes("/api/v2/app/preferences"), true);
});

test("同时兼容旧版 SID、大小写响应头和会话清除，不发送 Cookie 属性", () => {
  const client = new QbitClient("http://localhost:18080", "admin", "fake-password");
  client.receiveCookies({ "Set-Cookie": "SID=legacy; Path=/; HttpOnly" });
  assert.equal(client.cookie, "SID=legacy");
  client.receiveCookies({ "set-cookie": ["QBT_SID_8080=current; Path=/", "unrelated=ignore"] });
  assert.equal(client.cookie, "SID=legacy; QBT_SID_8080=current");
  client.receiveCookies({ "set-cookie": ["SID=; Max-Age=0", "QBT_SID_8080=current; Max-Age=0"] });
  assert.equal(client.cookie, "");
});

test("空响应不会绕过认证，版本接口拒绝访问时登录不成功", async () => {
  const client = new QbitClient("http://localhost", "admin", "fake-password", async req =>
    req.url.endsWith("auth/login")
      ? { status: 200, headers: {}, text: "" }
      : { status: 403, headers: {}, text: "Forbidden" });
  await assert.rejects(client.login(), /app\/version.*403/);
});

test("登录后版本接口返回 HTML 时拒绝把错误地址当作连接成功", async () => {
  const client = new QbitClient("http://localhost", "admin", "fake-password", async req => ({
    status: 200, headers: {},
    text: req.url.endsWith("auth/login") ? "" : "<html>Login</html>"
  }));
  await assert.rejects(client.login(), /版本接口返回异常/);
});

test("qBittorrent 部分失败报告已写入数量，错误不包含原始响应", async () => {
  const client = new QbitClient("http://localhost", "", "", async req => {
    if (req.url.endsWith("rss/setRule")) return { status: 500, headers: {}, text: "sensitive-body" };
    return response({});
  });
  const plan = { rows: [{ name: "media-library-42", rule: makeRule(note(), "/data") }], feeds: new Set(), enableRss: false };
  await assert.rejects(client.apply(plan, "media-library-"), e => /0\/1/.test(e.message) && !e.message.includes("sensitive-body"));
});

test("HTTP 传输不跟随重定向，不泄露请求认证信息", async t => {
  let destinationRequests = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: "/secret" }); res.end();
    } else { destinationRequests++; res.end("unexpected"); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const result = await transport({ url: `http://127.0.0.1:${server.address().port}/redirect`, headers: { Authorization: "Bearer test" } });
  assert.equal(result.status, 302);
  assert.equal(destinationRequests, 0);
});

test("HTTP 传输超时可终止请求", async t => {
  const server = http.createServer(() => {});
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  await assert.rejects(transport({ url: `http://127.0.0.1:${server.address().port}`, timeout: 30 }), /超过/);
});
