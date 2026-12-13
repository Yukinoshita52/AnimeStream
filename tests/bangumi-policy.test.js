"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Policy = require("../bangumi-policy");
const { transport, BangumiClient } = require("../core");
const { createBangumiTransport } = require("../network");
const native = require("../desktop-network");

const blocked = [
  { url: "https://next.bgm.tv/p1/timeline/10", method: "DELETE" },
  { url: "https://api.bgm.tv/v0/timeline/10", method: "delete" },
  ...["POST", "PATCH", "PUT"].map(method => ({ url: "https://next.bgm.tv/p1/timeline/10", method })),
  { url: "https://next.bgm.tv/p1/timeline", method: "POST" },
  { url: "https://bgm.tv/timeline/erase/10?gh=private" },
  { url: "https://bangumi.tv/timeline/delete/10" },
  { url: "https://chii.in/timeline/remove/10" },
  { url: "https://next.bgm.tv/p1/%2574imeline/10", method: "POST" },
  { url: "https://next.bgm.tv/p1/users/alice/timeline?erase=10" },
  { url: "https://bgm.tv/user/alice/timeline?action=delete&id=10" }
];

test("活动为整个插件的只读来源，包含旧网页删除链接和编码路径", () => {
  for (const options of blocked) assert.equal(Policy.blocks(options), true, options.url);
  for (const options of [
    { url: "https://next.bgm.tv/p1/users/alice/timeline?limit=20&until=10" },
    { url: "https://bgm.tv/user/alice/timeline?type=all&page=2" },
    { url: "https://api.bgm.tv/v0/users/-/collections/42", method: "PATCH" },
    { url: "https://api.bgm.tv/v0/users/-/collections/42/episodes", method: "PATCH" },
    { url: "https://api.bgm.tv/ep/1746120/status/remove", method: "POST" },
    { url: "https://api.bgm.tv/v0/users/timeline/collections/42", method: "PATCH" },
    { url: "https://next.bgm.tv/p1/users/timeline/timeline?limit=20" },
    { url: "http://127.0.0.1:18080/api/v2/rss/setRule", method: "POST" }
  ]) assert.equal(Policy.blocks(options), false, options.url);
});

test("核心备用传输和桌面主进程直接调用均在发送前阻断，不触发 HTTP", async () => {
  let sends = 0;
  for (const options of blocked) {
    await assert.rejects(transport(options), e => e.diagnosticCode === Policy.CODE);
    const result = await native.request(options, { net: { fetch: () => { sends++; throw new Error("不得联网"); } } });
    assert.equal(result.failure.code, Policy.CODE); assert.equal(result.failure.phase, "policy");
  }
  assert.equal(sends, 0);
});

test("共享请求层与注入客户端也拒绝远端活动删除，不入队或重试", async () => {
  let sends = 0, retries = 0;
  const send = createBangumiTransport(async () => { sends++; return { status: 204, text: "" }; }, { delay: async () => { retries++; } });
  for (const options of blocked.filter(r => /api\.bgm|next\.bgm/.test(r.url))) await assert.rejects(send(options), e => e.diagnosticCode === Policy.CODE);
  const client = new BangumiClient("alice", "fake", async () => { sends++; return { status: 204, text: "" }; });
  await assert.rejects(client.request("/timeline/10", "DELETE"), e => e.diagnosticCode === Policy.CODE);
  assert.equal(sends, 0); assert.equal(retries, 0);
});

test("主进程策略阻断只返回本地错误，不转成 GET 自动重试", async () => {
  let calls = 0, retry = 0;
  const send = createBangumiTransport(async () => { calls++; return { failure: { code: Policy.CODE, phase: "policy" } }; }, { delay: async () => { retry++; } });
  await assert.rejects(send({ url: "https://api.bgm.tv/v0/me" }), e => e.diagnosticCode === Policy.CODE);
  assert.equal(calls, 1); assert.equal(retry, 0);
});
