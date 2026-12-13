"use strict";
const BangumiPolicy = require("./bangumi-policy");

// Loaded by @electron/remote in the main process. Only plain results cross IPC;
// Response streams and AbortSignals stay in the process that owns the request.
async function request(options, runtime) {
  if (BangumiPolicy.blocks(options)) return { failure: { code: BangumiPolicy.CODE, phase: "policy", durationMs: 0 } };
  const net = runtime?.net || require("electron").net;
  const Controller = runtime?.Controller || AbortController;
  const controller = new Controller();
  const started = Date.now(); let phase = "connect", headersMs, status, bytes = 0, timer;
  const timeoutMs = options.timeout || 30000;
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(Object.assign(new Error("deadline"), { diagnosticCode: "TIMEOUT" })); }, timeoutMs);
  });
  try {
    const result = await Promise.race([(async () => {
      const res = await net.fetch(options.url, {
        method: options.method || "GET", headers: { ...options.headers, "Cache-Control": "no-cache" },
        ...(options.body != null ? { body: options.body } : {}),
        redirect: "manual", credentials: "omit", cache: "no-store", signal: controller.signal
      });
      phase = "body"; headersMs = Date.now() - started; status = res.status;
      if (!status || (status >= 300 && status < 400 && !(status === 304 && options.allowNotModified === true))) throw Object.assign(new Error("redirect"), { diagnosticCode: "REDIRECT" });
      const parts = [], reader = res.body?.getReader();
      if (reader) while (true) {
        const item = await reader.read(); if (item.done) break;
        const chunk = Buffer.from(item.value); bytes += chunk.length;
        if (bytes > Math.min(8 * 1024 * 1024, options.maxBytes || 8 * 1024 * 1024)) throw Object.assign(new Error("size"), { diagnosticCode: "RESPONSE_TOO_LARGE" });
        parts.push(chunk);
      }
      return { status, headers: { "content-type": res.headers.get("content-type") || "", "retry-after": res.headers.get("retry-after") || "", etag: res.headers.get("etag") || "", "last-modified": res.headers.get("last-modified") || "" },
        ...(options.responseType === "base64" ? { base64: Buffer.concat(parts).toString("base64") } : { text: Buffer.concat(parts).toString("utf8") }) };
    })(), deadline]);
    return { ...result, metrics: { phase: "complete", headersMs, bytes, durationMs: Date.now() - started } };
  } catch (e) {
    const code = e.diagnosticCode || (controller.signal.aborted ? "TIMEOUT" :
      /(?:net::)?(ERR_[A-Z0-9_]+|E[A-Z_]{3,30})/.exec(String(e.cause?.code || e.code || e.message))?.[1] || "NETWORK_ERROR");
    controller.abort();
    return { failure: { code, phase, status, headersMs, bytes, durationMs: Date.now() - started } };
  } finally { clearTimeout(timer); }
}

// 下载大文件到本地：只跟随指向白名单主机的 HTTPS 重定向，边写临时文件边计算 SHA-256，完成后改名。
async function download(options, runtime) {
  const net = runtime?.net || require("electron").net, fs = require("node:fs"), crypto = require("node:crypto");
  const Controller = runtime?.Controller || AbortController, controller = new Controller();
  const started = Date.now(), hosts = new Set(options.hosts || []), limit = options.maxBytes || 64 * 1024 * 1024;
  const temp = `${options.file}.${crypto.randomUUID()}.part`;
  let timer, bytes = 0, status, out;
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(Object.assign(new Error("deadline"), { diagnosticCode: "TIMEOUT" })); }, options.timeout || 600000);
  });
  try {
    return await Promise.race([(async () => {
      let url = new URL(options.url), res;
      for (let hop = 0; ; hop++) {
        if (url.protocol !== "https:" || !hosts.has(url.hostname) || url.port || url.username || url.password) throw Object.assign(new Error("host"), { diagnosticCode: "HOST_NOT_ALLOWED" });
        res = await net.fetch(url.href, { method: "GET", headers: { ...options.headers }, redirect: "manual", credentials: "omit", cache: "no-store", signal: controller.signal });
        status = res.status;
        if (status >= 300 && status < 400 && res.headers.get("location") && hop < 5) { url = new URL(res.headers.get("location"), url); continue; }
        break;
      }
      if (status !== 200) throw Object.assign(new Error("status"), { diagnosticCode: `HTTP_${status}` });
      const hash = crypto.createHash("sha256"), reader = res.body.getReader();
      out = fs.createWriteStream(temp, { flags: "wx" });
      let writeError = null;
      const failed = new Promise((resolve, reject) => out.once("error", error => { writeError = error; reject(Object.assign(error, { diagnosticCode: "WRITE_FAILED" })); }));
      failed.catch(() => {});
      while (true) {
        if (writeError) throw Object.assign(writeError, { diagnosticCode: "WRITE_FAILED" });
        const item = await reader.read(); if (item.done) break;
        const chunk = Buffer.from(item.value); bytes += chunk.length;
        if (bytes > limit) throw Object.assign(new Error("size"), { diagnosticCode: "RESPONSE_TOO_LARGE" });
        hash.update(chunk);
        if (!out.write(chunk)) await Promise.race([new Promise(resolve => out.once("drain", resolve)), failed]);
      }
      await new Promise((resolve, reject) => out.end(error => error ? reject(error) : resolve()));
      out = null;
      await fs.promises.rename(temp, options.file);
      return { status, bytes, sha256: hash.digest("hex"), durationMs: Date.now() - started };
    })(), deadline]);
  } catch (e) {
    controller.abort();
    if (out && !out.closed) await new Promise(resolve => { out.once("close", resolve); out.destroy(); });
    await fs.promises.unlink(temp).catch(() => {});
    const code = e.diagnosticCode || /(?:net::)?(ERR_[A-Z0-9_]+|E[A-Z_]{3,30})/.exec(String(e.cause?.code || e.code || e.message))?.[1] || "NETWORK_ERROR";
    return { failure: { code, status, bytes, durationMs: Date.now() - started } };
  } finally { clearTimeout(timer); }
}

// 仅公开作品、单集和种子可使用独立的直连会话。
let domesticSession;
async function mikanPublic(pathname, binary) {
  if (!/^\/(?:Home\/(?:Bangumi\/\d+|Episode\/[a-f0-9]{40})|Download\/(?:\d+\/)?[a-f0-9]{40}\.torrent)$/i.test(pathname))
    throw new Error("Invalid public Mikan path");
  if (!domesticSession) {
    const session = require("electron").session.fromPartition("animestream-mikan-direct");
    domesticSession = session.setProxy({ mode: "direct" }).then(() => session).catch(error => {
      domesticSession = null;
      throw error;
    });
  }
  return request({ url: "https://mikanime.tv" + pathname, responseType: binary ? "base64" : "text",
    maxBytes: 4 * 1024 * 1024 }, { net: await domesticSession });
}

function evict() { delete require.cache[require.resolve("./bangumi-policy")]; delete require.cache[__filename]; }
module.exports = { request, download, mikanPublic, evict };
