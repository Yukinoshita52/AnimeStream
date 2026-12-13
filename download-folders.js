"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { LibraryError } = require("./core");

const SUPPORTED = new Set(["win32", "darwin", "linux"]);

function isAbsoluteFolder(folder, platform) {
  if (platform === "win32") return /^[a-z]:[\\/]/i.test(folder) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(folder);
  return path.posix.isAbsolute(folder);
}

async function openFolder(folder, {
  platform = process.platform,
  openPath = value => require("electron").shell.openPath(value)
} = {}) {
  if (!SUPPORTED.has(platform)) throw new LibraryError("当前系统不支持打开文件夹");
  if (typeof folder !== "string" || !folder.trim() || folder !== folder.trim() ||
    /[\r\n\0]/.test(folder) || !isAbsoluteFolder(folder, platform)) {
    throw new LibraryError("请先填写有效的下载目录");
  }
  const target = (platform === "win32" ? path.win32 : path.posix).normalize(folder);
  try {
    await fs.mkdir(target, { recursive: true });
    if (!(await fs.stat(target)).isDirectory()) throw new Error("NOT_DIRECTORY");
    if (await openPath(target)) throw new Error("OPEN_FAILED");
  } catch {
    throw new LibraryError("无法打开下载文件夹，请检查目录是否有效及访问权限");
  }
  return target;
}

module.exports = { openFolder, isAbsoluteFolder };
