"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os");
const { openFolder } = require("../download-folders");
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ml-open-folder-"));
  assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + "ml-open-folder-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const opened = [];
  return {
    root,
    opened,
    openPath: async target => {
      opened.push(target);
      return "";
    }
  };
}

test("通过资源管理器打开已有目录，含空格与括号不作为命令执行", async t => {
  const f = await fixture(t),
    target = path.join(f.root, "[ANi] 测试 & (番剧)");
  await fs.mkdir(target);
  await fs.writeFile(path.join(target, "episode.mp4"), "keep");
  assert.equal(await openFolder(target, { openPath: f.openPath }), target);
  assert.deepEqual(f.opened, [target]);
  assert.equal(await fs.readFile(path.join(target, "episode.mp4"), "utf8"), "keep");
});
test("首次打开尚未创建的下载目录时只创建空文件夹", async t => {
  const f = await fixture(t),
    target = path.join(f.root, "作品", "下载");
  await openFolder(target, { openPath: f.openPath });
  assert.deepEqual(await fs.readdir(target), []);
  assert.deepEqual(f.opened, [target]);
});
test("相对路径、网址、控制字符和不支持的平台不传入系统打开接口", async () => {
  let opened = 0;
  const openPath = async () => {
    opened++;
    return "";
  };
  for (const value of ["", "../Downloads", "E:relative", "\\rooted", "https://example.com", "E:\\Downloads\nfile"])
    await assert.rejects(openFolder(value, { platform: "win32", openPath }), /有效的下载目录/);
  for (const value of ["", "Downloads", "E:\\Downloads", "https://example.com", "/Users/me/Downloads\nfile"])
    await assert.rejects(openFolder(value, { platform: "darwin", openPath }), /有效的下载目录/);
  await assert.rejects(openFolder("/Downloads", { platform: "android", openPath }), /不支持/);
  assert.equal(opened, 0);
});
test("目标是文件时保留原文件，不交给默认程序执行", async t => {
  const f = await fixture(t),
    target = path.join(f.root, "file.exe");
  await fs.writeFile(target, "do not execute");
  await assert.rejects(openFolder(target, { openPath: f.openPath }), /无法打开/);
  assert.equal(f.opened.length, 0);
  assert.equal(await fs.readFile(target, "utf8"), "do not execute");
});
test("系统打开失败不把原始错误或路径正文输出到提示", async t => {
  const f = await fixture(t);
  await assert.rejects(
    openFolder(f.root, { openPath: async () => "private-native-details" }),
    e => /无法打开/.test(e.message) && !e.message.includes("private-native")
  );
  await assert.rejects(
    openFolder(f.root, {
      openPath: async () => {
        throw new Error("private-native-details");
      }
    }),
    e => !e.message.includes("private-native")
  );
});
