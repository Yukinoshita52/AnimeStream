"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { BangumiClient } = require("../core");
const native = require("../desktop-network");
const { createBangumiTransport, requestRoute } = require("../network");

function network(handle) {
  const requests = [];
  const net = { fetch: async (url, options) => {
    const req = { url, ...options }; requests.push(req);
    return handle(req);
  } };
  return { requests, send: createBangumiTransport(options => native.request(options, { net }), { retries: 0 }) };
}

test("Bangumi 使用桌面网络，禁用 Cookie、自动重定向与响应缓存", async () => {
  const n = network(() => new Response('{"id":584847}'));
  const result = await n.send({ url: "https://api.bgm.tv/v0/subjects/584847", headers: { Authorization: "Bearer test-token" } });
  assert.equal(result.status, 200);
  assert.equal(JSON.parse(result.text).id, 584847);
  const req = n.requests[0];
  assert.equal(req.redirect, "manual");
  assert.equal(req.credentials, "omit");
  assert.equal(req.cache, "no-store");
  assert.equal(req.headers["Cache-Control"], "no-cache");
  assert.equal(req.headers.Authorization, "Bearer test-token");
});

test("仅显式允许的资源订阅支持304并返回缓存验证器，其他请求仍拒绝3xx",async()=>{
  const net={fetch:async()=>new Response(null,{status:304,headers:{ETag:'"rss-v1"',"Last-Modified":"Fri, 30 Oct 2026 08:00:00 GMT"}})};
  const good=await native.request({url:"https://mikanani.me/RSS/test",allowNotModified:true},{net});assert.equal(good.status,304);assert.equal(good.headers.etag,'"rss-v1"');assert(good.headers["last-modified"]);
  const denied=await native.request({url:"https://api.bgm.tv/v0/me"},{net});assert.equal(denied.failure.code,"REDIRECT");
});

test("桌面网络保留单集撤销的 type 0，请求只包含目标章节", async () => {
  const n = network(req => req.method === "POST" ? new Response('{"code":200,"error":"OK"}') : new Response(null, { status: 204 }));
  const client = new BangumiClient("alice", "test-token", n.send);
  await client.write(584847, { patch: {}, episodeChanges: [{ id: 1746120, type: 0 }] });
  assert.equal(n.requests.length, 2);
  assert.equal(n.requests[0].method, "PATCH");
  assert.deepEqual(JSON.parse(n.requests[0].body), { episode_id: [1746120], type: 0 });
  assert.equal(n.requests[1].url, "https://api.bgm.tv/ep/1746120/status/remove");
  assert.equal(n.requests[1].method, "POST");
  assert.equal(n.requests[1].body, "");
});

test("桌面网络拒绝重定向，不向其他地址发送 Token，也不重试写入", async () => {
  const n = network(() => new Response(null, { status: 302, headers: { Location: "https://other.test/" } }));
  await assert.rejects(n.send({ url: "https://api.bgm.tv/v0/me", headers: { Authorization: "Bearer test-token" } }), /重定向/);
  assert.equal(n.requests.length, 1);
  assert.equal(n.requests[0].signal.aborted, true);
});

test("桌面网络失败提示检查系统代理，不泄露原始错误或自动重试", async () => {
  const n = network(() => { throw new Error("private proxy failure test-token"); });
  await assert.rejects(n.send({ url: "https://api.bgm.tv/v0/me" }), e => /系统代理/.test(e.message) && !/private|test-token/.test(e.message));
  assert.equal(n.requests.length, 1);
});

test("桌面网络超时终止请求", async () => {
  const n = network(req => new Promise((resolve, reject) => req.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })));
  await assert.rejects(n.send({ url: "https://api.bgm.tv/v0/me", timeout: 10 }), /超时/);
  assert.equal(n.requests[0].signal.aborted, true);
});

test("桌面网络在响应中断时拒绝把部分进度视为成功", async () => {
  const n = network(() => new Response(new ReadableStream({ pull(controller) { controller.error(new Error("private read failure")); } })));
  await assert.rejects(n.send({ url: "https://api.bgm.tv/v0/me" }), /响应读取失败/);
});

test("桌面网络保留 8 MiB 响应上限", async () => {
  const n = network(() => new Response("x".repeat(8 * 1024 * 1024 + 1)));
  await assert.rejects(n.send({ url: "https://api.bgm.tv/v0/me" }), /8 MiB/);
  assert.equal(n.requests[0].signal.aborted, true);
});

test("主进程硬截止时间不会等待不响应 AbortSignal 的请求", async () => {
  const result = await native.request({ url: "https://api.bgm.tv/v0/me", timeout: 10 }, { net: { fetch: () => new Promise(() => {}) } });
  assert.equal(result.failure.code, "TIMEOUT");
  assert.equal(result.failure.phase, "connect");
});

test("日志区分等待响应与读取正文超时", async () => {
  const result = await native.request({ url: "https://api.bgm.tv/v0/me", timeout: 10 }, {
    net: { fetch: async () => new Response(new ReadableStream({ pull: () => new Promise(() => {}) })) }
  });
  assert.equal(result.failure.code, "TIMEOUT");
  assert.equal(result.failure.phase, "body");
  assert.equal(typeof result.failure.headersMs, "number");
});

test("临时错误只重试 GET 一次；认证错误与写入都不重试", async () => {
  let count = 0;
  const logs = [];
  const send = createBangumiTransport(async () => {
    count++;
    return count === 1 ? { failure: { code: "TIMEOUT", phase: "connect" } } : { status: 200, headers: {}, text: "{}" };
  }, { log: (event, fields) => logs.push({ event, ...fields }), delay: async () => {} });
  assert.equal((await send({ url: "https://api.bgm.tv/v0/me" })).status, 200);
  assert.equal(count, 2); assert.equal(logs.filter(x => x.event === "request.retry").length, 1);
  let writes = 0;
  const failing = createBangumiTransport(async () => { writes++; return { failure: { code: "TIMEOUT", phase: "connect" } }; }, { delay: async () => {} });
  await assert.rejects(failing({ url: "https://api.bgm.tv/v0/me", method: "PATCH" }), /超时/);
  assert.equal(writes, 1);
  let auth = 0;
  const unauthorized = createBangumiTransport(async () => { auth++; return { status: 401, headers: {}, text: "{}" }; });
  assert.equal((await unauthorized({ url: "https://api.bgm.tv/v0/me" })).status, 401); assert.equal(auth, 1);
});

test("相同在途读取会合并，完成后的进度不会被缓存，账号凭证参与隔离", async () => {
  let calls = 0, finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const send = createBangumiTransport(async () => { calls++; await gate; return { status: 200, headers: {}, text: "{}" }; });
  const options = { url: "https://api.bgm.tv/v0/me", headers: { Authorization: "Bearer one" } };
  const first = send(options), second = send(options);
  const other = send({ ...options, headers: { Authorization: "Bearer two" } });
  assert.equal(first, second); assert.notEqual(first, other);
  finish(); await Promise.all([first, second, other]);
  assert.equal(calls, 2); await send(options); assert.equal(calls, 3);
});

test("请求队列限制并发，排队不计入网络超时，失败会释放后续任务", async () => {
  let active = 0, maximum = 0;
  const gates = [];
  const send = createBangumiTransport(async options => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => gates.push(resolve)); active--;
    return options.url.endsWith("1") ? { failure: { code: "NETWORK_ERROR" } } : { status: 200, headers: {}, text: "{}" };
  }, { maxConcurrent: 1, retries: 0 });
  const first = assert.rejects(send({ url: "https://api.bgm.tv/v0/subjects/1" }));
  const second = send({ url: "https://api.bgm.tv/v0/subjects/2" });
  await new Promise(resolve => setImmediate(resolve)); gates.shift()(); await first;
  await new Promise(resolve => setImmediate(resolve)); gates.shift()(); await second;
  assert.equal(maximum, 1);
});

test("日志路由去掉账号与全部查询参数，错误不包含私密原文", () => {
  assert.deepEqual(requestRoute("https://api.bgm.tv/v0/users/alice/collections?access_token=private"), { host: "api.bgm.tv", path: "/v0/users/{user}/collections" });
  assert.deepEqual(requestRoute("https://bgm.tv/user/alice/timeline?type=all&page=2"), { host: "bgm.tv", path: "/user/{user}/timeline" });
});

test("网页兼容读取仅开放无凭证 GET 时光胶囊，不扩展其他网页或写接口", async () => {
  let calls = 0;
  const send = createBangumiTransport(async () => { calls++; return { status: 200, text: "public timeline" }; });
  assert.equal((await send({ url: "https://bgm.tv/user/alice/timeline?type=all&page=1" })).status, 200);
  for (const options of [
    { url: "https://bgm.tv/user/alice" }, { url: "https://bgm.tv/user/alice/timeline?token=secret" },
    { url: "https://bgm.tv:8443/user/alice/timeline" },
    { url: "https://bgm.tv/user/alice/timeline", method: "POST" },
    { url: "https://bgm.tv/user/alice/timeline", headers: { authorization: "Bearer private" } },
    { url: "https://bgm.tv/user/alice/timeline", headers: { Cookie: "private" } }
  ]) await assert.rejects(send(options), /地址无效/);
  assert.equal(calls, 1);
});

test("服务端较长 Retry-After 秒数或日期不会触发立即重试", async () => {
  for (const value of ["120", new Date(Date.now() + 120000).toUTCString()]) {
    let calls = 0;
    const send = createBangumiTransport(async () => { calls++; return { status: 429, headers: { "retry-after": value }, text: "{}" }; },
      { delay: async () => { throw new Error("不应等待或重试"); } });
    assert.equal((await send({ url: "https://api.bgm.tv/v0/me" })).status, 429);
    assert.equal(calls, 1);
  }
});
