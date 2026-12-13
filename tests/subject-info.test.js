"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { SubjectInfo, pick } = require("../subject-info");

const subject = {
  type: 2, summary: "  简介正文  ", rating: { score: 8.1, rank: 120, total: 3456 },
  tags: [{ name: "校园", count: 9 }, { name: "" }, { name: "恋爱" }],
  infobox: [{ key: "中文名", value: "青之箱" }, { key: "动画制作", value: "Telecom" }, { key: "放送开始", value: "2025年10月" },
    { key: "导演", value: [{ v: "甲" }, { v: "乙" }] }]
};
const memory = (raw = null) => {
  const io = { raw, writes: 0, read: async () => io.raw, write: async (text, expected) => { assert.equal(io.raw, expected); io.raw = text; io.writes++; } };
  return io;
};

test("只保留展示用字段，按类型顺序挑选 infobox", () => {
  const item = pick(subject);
  assert.equal(item.summary, "简介正文");
  assert.deepEqual([item.score, item.rank, item.votes], [8.1, 120, 3456]);
  assert.deepEqual(item.tags, ["校园", "恋爱"]);
  assert.deepEqual(item.infobox, [["放送开始", "2025年10月"], ["导演", "甲、乙"], ["动画制作", "Telecom"]]);
  assert.deepEqual(pick({}), { name_cn: "", summary: "", score: 0, rank: 0, votes: 0, tags: [], infobox: [] });
});

test("同一条目并发只请求一次，结果写入缓存并在 6 小时内视为新鲜", async () => {
  let now = 1000, calls = 0, release;
  const io = memory(), info = new SubjectInfo("x", { io, now: () => now });
  const client = { request: async path => { calls++; assert.equal(path, "/subjects/7"); await new Promise(r => { release = r; }); return subject; } };
  const a = info.fetch(7, client), b = info.fetch(7, client);
  await new Promise(r => setTimeout(r, 5)); release();
  assert.equal(await a, await b);
  assert.equal(calls, 1);
  assert.equal(io.writes, 1);
  assert.equal(JSON.parse(io.raw).items["7"].summary, "简介正文");
  const reloaded = new SubjectInfo("x", { io, now: () => now });
  await reloaded.load();
  assert.equal(reloaded.fresh(reloaded.cached(7)), true);
  now += 6 * 60 * 60 * 1000;
  assert.equal(reloaded.fresh(reloaded.cached(7)), false);
});

test("缓存文件损坏时只在内存里使用新数据，不覆盖原文件", async () => {
  const io = memory("{broken"), info = new SubjectInfo("x", { io });
  await info.fetch(1, { request: async () => subject });
  assert.equal(io.raw, "{broken");
  assert.equal(io.writes, 0);
  assert.equal(info.cached(1).summary, "简介正文");
});

test("请求失败时抛出且不写缓存，下次可以重试", async () => {
  const io = memory(), info = new SubjectInfo("x", { io });
  await assert.rejects(info.fetch(1, { request: async () => { throw new Error("offline"); } }), /offline/);
  assert.equal(info.cached(1), null);
  assert.equal((await info.fetch(1, { request: async () => subject })).score, 8.1);
});

test("读取缓存文件失败后下次仍会重试，不永久失效", async () => {
  const io = memory(), info = new SubjectInfo("x", { io });
  const read = io.read;
  io.read = async () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); };
  await assert.rejects(info.fetch(1, { request: async () => subject }), /busy/);
  io.read = read;
  assert.equal((await info.fetch(1, { request: async () => subject })).score, 8.1);
});

test("缓存文件被另一处改过时读回合并再写，之后继续落盘", async () => {
  let now = 10;
  const io = memory(), info = new SubjectInfo("x", { io, now: () => now });
  await info.fetch(1, { request: async () => subject });
  io.raw = JSON.stringify({ version: 1, items: { 9: { ...pick(subject), at: 5 } } }) + "\n";
  now = 20; await info.fetch(2, { request: async () => subject });
  assert.deepEqual(Object.keys(JSON.parse(io.raw).items).sort(), ["1", "2", "9"]);
  now = 30; await info.fetch(3, { request: async () => subject });
  assert.deepEqual(Object.keys(JSON.parse(io.raw).items).sort(), ["1", "2", "3", "9"]);
});

test("缓存项字段类型不对时丢弃，不让详情页渲染出错", async () => {
  const bad = { ...pick(subject), at: 1, score: "8" };
  const io = memory(JSON.stringify({ version: 1, items: { 1: bad, 2: { ...pick(subject), at: 1 } } }));
  const info = new SubjectInfo("x", { io });
  await info.load();
  assert.equal(info.cached(1), null);
  assert.equal(info.cached(2).score, 8.1);
});
