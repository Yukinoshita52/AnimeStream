"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { CoverCache, coverUrl, coverName } = require("../cover-cache");
const native = require("../desktop-network");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1sAAAAASUVORK5CYII=", "base64");
const url = id => `https://lain.bgm.tv/pic/cover/l/ab/cd/${id}.jpg`;
const response = () => ({ status: 200, headers: { "content-type": "image/png" }, base64: PNG.toString("base64") });
async function fixture(t, request = async () => response(), options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ml-covers-"));
  const folder = path.join(root, "cache", "covers"), cache = new CoverCache(folder, request, options);
  t.after(async () => { cache.dispose(); await cache.mutations; await fs.rm(root, { recursive: true, force: true }); });
  return { root, folder, cache };
}

test("封面二进制传输保持原始字节，不携带认证与 Cookie，不跟随重定向", async t => {
  let seen, calls = 0;
  const { cache } = await fixture(t, options => native.request(options, { net: { fetch: async (u, o) => {
    seen = { url: u, ...o }; calls++; return new Response(PNG, { headers: { "content-type": "image/png" } });
  } } }));
  const file = await cache.get(url(1));
  assert.deepEqual(await fs.readFile(file), PNG);
  assert.equal(seen.credentials, "omit"); assert.equal(seen.redirect, "manual");
  assert.equal(seen.headers.Authorization, undefined); assert.equal(seen.headers.Cookie, undefined);
  assert.equal(seen.headers.Referer, undefined); assert.equal(calls, 1);
});

test("重绘合并相同下载，重启后离线命中，地址变化下载新封面", async t => {
  let calls = 0;
  const { folder, cache } = await fixture(t, async () => { calls++; return response(); });
  const [a, b] = await Promise.all([cache.get(url(1)), cache.get(url(1))]);
  assert.equal(a, b); assert.equal(calls, 1);
  const offline = new CoverCache(folder, () => { throw new Error("offline"); });
  assert.equal(await offline.get(url(1)), a);
  assert.notEqual(await cache.get(url(2)), a); assert.equal(calls, 2);
  offline.dispose();
});

test("CDN 失败冷却期间不反复请求，冷却后可恢复", async t => {
  let now = 1, calls = 0;
  const { cache } = await fixture(t, async () => { calls++; return calls === 1 ? { failure: { code: "TIMEOUT", phase: "connect" } } : response(); }, { now: () => now });
  assert.equal(await cache.get(url(1)), null); assert.equal(await cache.get(url(1)), null);
  assert.equal(calls, 1); now += 60001;
  assert.ok(await cache.get(url(1))); assert.equal(calls, 2);
});

test("最多两个封面并发；清空阻止旧请求落盘并取消排队", async t => {
  const gates = [], seen = [];
  const { cache } = await fixture(t, async options => { seen.push(options.url); return new Promise(resolve => gates.push(() => resolve(response()))); });
  const jobs = [1, 2, 3].map(id => cache.get(url(id)));
  while (gates.length < 2 || cache.queue.length < 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(cache.active, 2); assert.equal(seen.length, 2);
  await cache.clear(); gates.forEach(resolve => resolve());
  assert.deepEqual(await Promise.all(jobs), [null, null, null]);
  assert.equal((await cache.summary()).count, 0); assert.equal(seen.length, 2);
});

test("卸载不产生迟到文件；关闭缓存不联网，重新启用仍复用原文件", async t => {
  let resolve, enabled = true, calls = 0;
  const { cache } = await fixture(t, async () => { calls++; return response(); }, { enabled: () => enabled });
  const file = await cache.get(url(1)); enabled = false;
  assert.equal(await cache.get(url(1)), null); assert.equal(calls, 1);
  enabled = true; assert.equal(await cache.get(url(1)), file);
  cache.request = () => new Promise(r => { resolve = r; });
  const late = cache.get(url(2));
  while (!resolve) await new Promise(r => setTimeout(r, 5));
  cache.dispose(); resolve(response()); assert.equal(await late, null);
  assert.equal((await cache.summary()).count, 1);
});

test("拒绝 HTML、MIME 不符和截断图片，不写入缓存", async t => {
  const { cache } = await fixture(t);
  const bad = [
    { status: 200, headers: { "content-type": "image/png" }, base64: Buffer.from("<html>proxy login</html>").toString("base64") },
    { ...response(), headers: { "content-type": "text/html" } },
    { ...response(), base64: PNG.subarray(0, 40).toString("base64") },
    { ...response(), status: 404 }
  ];
  for (let i = 0; i < bad.length; i++) { cache.request = async () => bad[i]; assert.equal(await cache.get(url(i)), null); }
  assert.equal((await cache.summary()).count, 0);
});

test("坏缓存重新下载，文件后缀按图片内容决定", async t => {
  let calls = 0;
  const { cache } = await fixture(t, async () => { calls++; return response(); });
  const file = await cache.get(url(1)); assert.ok(file.endsWith(".png"));
  await fs.writeFile(file, "broken");
  assert.equal(await cache.get(url(1)), file); assert.equal(calls, 2);
  assert.deepEqual(await fs.readFile(file), PNG);
});

test("清空只删除缓存自己的普通文件，保留其他文件", async t => {
  const { cache, folder } = await fixture(t);
  await cache.get(url(1)); await fs.writeFile(path.join(folder, "keep.txt"), "keep");
  assert.equal(await cache.clear(), 1);
  assert.equal(await fs.readFile(path.join(folder, "keep.txt"), "utf8"), "keep");
});

test("缓存数量和空间超限时清理最旧封面", async t => {
  const { cache } = await fixture(t, undefined, { maxFiles: 1, maxBytes: PNG.length + 1 });
  const first = await cache.get(url(1)), second = await cache.get(url(2));
  assert.ok(second); await assert.rejects(fs.access(first), { code: "ENOENT" });
  assert.deepEqual(await cache.summary(), { count: 1, bytes: PNG.length, active: 0, pending: 0 });
});

test("拒绝缓存父目录链接，清理不进入外部目录", async t => {
  const { root, cache } = await fixture(t);
  const outside = path.join(root, "outside"); await fs.mkdir(outside);
  const marker = path.join(outside, "a".repeat(64) + ".png"); await fs.writeFile(marker, PNG);
  await fs.symlink(outside, path.join(root, "cache"), "junction");
  assert.equal(await cache.get(url(1)), null); await assert.rejects(cache.clear(), /CACHE_PATH/);
  assert.deepEqual(await fs.readFile(marker), PNG);
});

test("只缓存 Bangumi HTTPS 公共封面地址，拒绝凭证和其他路径", async () => {
  for (const value of ["http://lain.bgm.tv/pic/cover/l/a.jpg", "https://user:pass@lain.bgm.tv/pic/cover/a.jpg",
    "https://lain.bgm.tv.evil.test/pic/cover/a.jpg", "https://lain.bgm.tv/pic/user/a.jpg", url(1) + "?token=secret", url(1) + "#x"]) assert.equal(coverUrl(value), null);
  assert.equal(coverUrl(url(1)), url(1));
});

test("二进制响应仍执行大小上限与正文超时，不返回部分图片", async () => {
  const tooLarge = await native.request({ url: url(1), maxBytes: 32, responseType: "base64" }, {
    net: { fetch: async () => new Response(PNG) }
  });
  assert.equal(tooLarge.failure.code, "RESPONSE_TOO_LARGE"); assert.equal(tooLarge.base64, undefined);
  const timeout = await native.request({ url: url(1), timeout: 10, responseType: "base64" }, {
    net: { fetch: async () => new Response(new ReadableStream({ start() {} })) }
  });
  assert.equal(timeout.failure.code, "TIMEOUT"); assert.equal(timeout.failure.phase, "body");
});

test("封面以作品名和 Bangumi ID 命名，标题同名不混淆，地址更新保留不同版本", async t => {
  const { cache } = await fixture(t);
  const a = await cache.get(url(1), { bgm_id: 42, title: "同名作品" });
  const b = await cache.get(url(2), { bgm_id: 43, title: "同名作品" });
  const updated = await cache.get(url(3), { bgm_id: 42, title: "同名作品" });
  assert.match(path.basename(a), /^同名作品 \[42\]--[a-f0-9]{16}\.png$/);
  assert.match(path.basename(b), /^同名作品 \[43\]--[a-f0-9]{16}\.png$/);
  assert.notEqual(updated, a);
  assert.equal((await cache.summary()).count, 3);
});

test("文件名清理 Windows 禁用字符与路径，截断长标题，保留 Unicode 作品名", () => {
  const key = "a".repeat(64);
  const name = coverName(key, { bgm_id: 42, title: '..\\目录/千岁:同学?*<>|"\n . ' }, "jpg");
  assert.equal(name, "目录 千岁 同学 [42]--aaaaaaaaaaaaaaaa.jpg");
  const long = coverName(key, { bgm_id: 42, title: "动画🌸".repeat(100) }, "jpg");
  assert.equal([...long.split(" [42]")[0]].length, 70);
  assert.ok(!long.includes("�"));
  assert.equal(coverName(key, { bgm_id: 42 }, "png"), "未命名作品 [42]--aaaaaaaaaaaaaaaa.png");
});

test("旧哈希缓存离线改名，原始字节和修改时间不变，重启继续命中", async t => {
  let requests = 0, renames = 0;
  const { cache, folder } = await fixture(t, async () => { requests++; return response(); });
  const old = await cache.get(url(1)), before = await fs.stat(old);
  cache.rename = async (from, to) => { renames++; await fs.rename(from, to); };
  cache.request = async () => { throw new Error("must stay offline"); };
  const report = await cache.renameKnown([{ fm: { bgm_id: 42, title: "千岁同学", cover: url(1) } }]);
  assert.deepEqual(report, { renamed: 1, unmatched: 0, failed: 0 });
  const named = await cache.get(url(1), { bgm_id: 42, title: "千岁同学" });
  assert.deepEqual(await fs.readFile(named), PNG);
  assert.equal((await fs.stat(named)).mtimeMs, before.mtimeMs);
  await assert.rejects(fs.access(old), { code: "ENOENT" });
  const offline = new CoverCache(folder, cache.request);
  assert.equal(await offline.get(url(1), { bgm_id: 42, title: "千岁同学" }), named);
  assert.equal(await offline.get(url(1)), named);
  assert.equal(requests, 1); assert.equal(renames, 1); offline.dispose();
  cache.cached = async () => { throw new Error("already named files should not be reread at startup"); };
  assert.deepEqual(await cache.renameKnown([{ fm: { bgm_id: 42, title: "千岁同学", cover: url(1) } }]),
    { renamed: 0, unmatched: 0, failed: 0 });
});

test("作品更名复用图片；多个条目共用 URL 不反复更名或重复下载", async t => {
  let requests = 0;
  const { cache } = await fixture(t, async () => { requests++; return response(); });
  const old = await cache.get(url(1), { bgm_id: 42, title: "旧标题" });
  const renamed = await cache.get(url(1), { bgm_id: 42, title: "新标题" });
  assert.notEqual(old, renamed);
  assert.match(path.basename(renamed), /^新标题 \[42\]/);
  assert.equal(await cache.get(url(1), { bgm_id: 43, title: "另一条目" }), renamed);
  assert.equal(requests, 1); assert.equal((await cache.summary()).count, 1);
});

test("旧缓存目标同名冲突时保留两侧，不覆盖已有图片", async t => {
  const { cache, folder } = await fixture(t);
  const old = await cache.get(url(1)), key = createHash("sha256").update(url(1)).digest("hex");
  const info = { bgm_id: 42, title: "作品" }, target = path.join(folder, coverName(key, info, "png"));
  await fs.writeFile(target, "user content");
  assert.equal(await cache.get(url(1), info), old);
  assert.equal(await fs.readFile(target, "utf8"), "user content");
  assert.deepEqual(await fs.readFile(old), PNG);
});

test("迁移只更名已有可识别缓存，不下载未浏览作品或误认未知旧图片", async t => {
  let requests = 0;
  const { cache } = await fixture(t, async () => { requests++; return response(); });
  await cache.get(url(1)); await cache.get(url(2));
  const report = await cache.renameKnown([{ fm: { bgm_id: 42, title: "作品", cover: url(1) } },
    { fm: { bgm_id: 43, title: "未下载作品", cover: url(3) } }]);
  assert.deepEqual(report, { renamed: 1, unmatched: 1, failed: 0 });
  assert.equal(requests, 2);
});

test("新版文件参与统计、空间限制与清空，其他图片和目录保持原样", async t => {
  const { cache, folder } = await fixture(t, undefined, { maxFiles: 1 });
  const first = await cache.get(url(1), { bgm_id: 42, title: "作品一" });
  const second = await cache.get(url(2), { bgm_id: 43, title: "作品二" });
  await assert.rejects(fs.access(first), { code: "ENOENT" });
  assert.deepEqual(await fs.readFile(second), PNG);
  await fs.writeFile(path.join(folder, "自己保存的图片.png"), PNG);
  await fs.mkdir(path.join(folder, "子目录"));
  assert.equal((await cache.summary()).count, 1);
  assert.equal(await cache.clear(), 1);
  assert.deepEqual(await fs.readFile(path.join(folder, "自己保存的图片.png")), PNG);
  assert.ok((await fs.stat(path.join(folder, "子目录"))).isDirectory());
});

test("清空时作废正在等待的改名，旧缓存不会在清空后重新出现", async t => {
  const { cache, folder } = await fixture(t);
  await cache.get(url(1));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const blocking = cache.mutate(() => gate);
  const read = cache.get(url(1), { bgm_id: 42, title: "作品" });
  const clearing = cache.clear(); release(); await blocking; await clearing;
  assert.equal(await read, null);
  assert.deepEqual(await fs.readdir(folder), []);
});

test("列表封面使用图床 400px 缩略图，只映射 lain.bgm.tv 的封面地址", () => {
  const { thumbnailUrl } = require("../cover-cache");
  assert.equal(thumbnailUrl("https://lain.bgm.tv/pic/cover/l/0f/2f/118165_f0m8c.jpg"), "https://lain.bgm.tv/r/400/pic/cover/l/0f/2f/118165_f0m8c.jpg");
  assert.equal(thumbnailUrl("https://lain.bgm.tv/pic/cover/c/0f/2f/118165_f0m8c.jpg"), "https://lain.bgm.tv/r/400/pic/cover/l/0f/2f/118165_f0m8c.jpg");
  assert.equal(coverUrl("https://lain.bgm.tv/r/400/pic/cover/l/0f/2f/118165_f0m8c.jpg"), "https://lain.bgm.tv/r/400/pic/cover/l/0f/2f/118165_f0m8c.jpg");
  for (const value of ["https://lain.bgm.tv/r/400/pic/cover/l/a.jpg", "https://lain.bgm.tv/pic/user/l/a.jpg", "https://evil.test/pic/cover/l/a.jpg", "", null])
    assert.equal(thumbnailUrl(value), null, String(value));
  assert.equal(coverUrl("https://lain.bgm.tv/r/800/pic/cover/l/a.jpg"), null);
});
