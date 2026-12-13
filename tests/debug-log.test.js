"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { DebugLog, safeFields } = require("../debug-log");

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "media-library-debug-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let enabled = true;
  const logger = new DebugLog(path.join(root, "logs"), () => enabled, options);
  const text = async () => (await logger.files()).map(f => path.join(logger.folder, f.name));
  return { root, logger, text, enable: value => { enabled = value; } };
}

test("关闭日志不会创建目录，重新启用后记录，关闭后保留原有日志", async t => {
  const f = await fixture(t); f.enable(false);
  await f.logger.record("request.start", { requestId: 1 });
  assert.equal((await f.logger.summary()).count, 0);
  assert.deepEqual(await fs.readdir(f.root), []);
  f.enable(true); await f.logger.record("request.start", { requestId: 2 });
  const [file] = await f.text(), before = await fs.readFile(file, "utf8");
  f.enable(false); await f.logger.record("request.start", { requestId: 3 });
  assert.equal(await fs.readFile(file, "utf8"), before);
});

test("日志只保留诊断白名单，排除认证信息、正文、原始错误及带查询参数的地址", async t => {
  const f = await fixture(t);
  await f.logger.record("request.failed", { requestId: 1, phase: "connect", code: "ERR_CONNECTION_RESET", durationMs: 30,
    host: "api.bgm.tv", path: "/v0/users/{user}/collections", headers: { Authorization: "Bearer private-token" },
    token: "private-token", body: "private-body", response: "private-response", message: "private-message",
    reason: "Bearer private-token", operation: "https://example.test/?token=private-token" });
  const row = JSON.parse(await fs.readFile((await f.text())[0], "utf8"));
  assert.equal(row.phase, "connect"); assert.equal(row.code, "ERR_CONNECTION_RESET");
  assert.equal(row.path, "/v0/users/{user}/collections");
  assert.equal(/private|Bearer|Authorization/.test(JSON.stringify(row)), false);
  assert.deepEqual(safeFields({ host: "bgm.tv", path: "/user/{user}/timeline", html: "private-page" }),
    { host: "bgm.tv", path: "/user/{user}/timeline" });
  assert.deepEqual(safeFields({version:"1.0.0"}),{version:"1.0.0"});
});

test("日志自动轮转并限制文件数量，最后的请求记录保留", async t => {
  const f = await fixture(t, { maxBytes: 350, maxFiles: 2 });
  for (let requestId = 0; requestId < 24; requestId++) await f.logger.record("request.completed", { requestId, phase: "complete", durationMs: 300 });
  const files = await f.logger.files();
  assert.ok(files.length <= 2); assert.ok(files.every(file => file.size <= 350));
  const combined = (await Promise.all((await f.text()).map(file => fs.readFile(file, "utf8")))).join("");
  assert.match(combined, /"requestId":23/);
});

test("清空仅删除插件日志，保留其他文件和子目录，停止日志后可保持为空", async t => {
  const f = await fixture(t);
  const pending = f.logger.record("request.start", { requestId: 1 });
  await f.logger.flush();
  await fs.writeFile(path.join(f.logger.folder, "unrelated.txt"), "keep");
  await fs.mkdir(path.join(f.logger.folder, "other"));
  await fs.writeFile(path.join(f.logger.folder, "other", "debug-2026-10-21.jsonl"), "keep");
  f.enable(false); const deleted = await f.logger.clear(); await pending;
  assert.equal(deleted, 1); assert.equal((await f.logger.summary()).count, 0);
  assert.equal(await fs.readFile(path.join(f.logger.folder, "unrelated.txt"), "utf8"), "keep");
  assert.equal(await fs.readFile(path.join(f.logger.folder, "other", "debug-2026-10-21.jsonl"), "utf8"), "keep");
});

test("日志目录访问失败不阻断请求，记录可读的文件错误状态", async t => {
  const f = await fixture(t); await fs.writeFile(f.logger.folder, "not a directory");
  await f.logger.record("request.start", { requestId: 1 });
  assert.match(f.logger.lastError, /日志文件访问失败/);
});

test("拒绝将日志写入符号链接指向的库外目录", async t => {
  const f = await fixture(t), external = path.join(f.root, "external"); await fs.mkdir(external);
  try { await fs.symlink(external, f.logger.folder, process.platform === "win32" ? "junction" : "dir"); }
  catch (e) { if (e.code === "EPERM") { t.skip("系统不允许创建测试链接"); return; } throw e; }
  await f.logger.record("request.start", { requestId: 1 });
  assert.deepEqual(await fs.readdir(external), []);
  await assert.rejects(f.logger.clear());
});
