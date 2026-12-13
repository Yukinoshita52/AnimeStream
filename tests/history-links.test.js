"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Links = require("../history-links");

test("核对链接编码库名并携带稳定账号、作品与活动 ID", () => {
  const url = new URL(Links.create({ vault: "媒体 库 & #中文", uid: 7, subjectId: 42, eventId: 10 }));
  assert.equal(url.protocol, "obsidian:"); assert.equal(url.hostname, "media-library");
  assert.equal(url.searchParams.get("vault"), "媒体 库 & #中文");
  assert.deepEqual(Links.parse(Object.fromEntries(url.searchParams)), { vault: "媒体 库 & #中文", uid: 7, subjectId: 42, eventId: 10 });
  assert.equal(Links.parse({ vault: "a", uid: "7", subject: "42" }).eventId, null);
});

test("核对链接不接受写入字段、任意 action、非法 ID 或空库名", () => {
  const p = { action: "media-library", vault: "a", uid: "7", subject: "42", event: "10" };
  for (const change of [{ action: "delete" }, { delete: "true" }, { time: "2001" }, { uid: "0" }, { subject: "1e2" }, { event: "-1" }, { event: "1.5" }, { subject: "9007199254740992" }, { vault: " " }]) assert.throws(() => Links.parse({ ...p, ...change }));
});
