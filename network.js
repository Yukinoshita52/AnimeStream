"use strict";

const crypto = require("node:crypto");
const { LibraryError, webUrl } = require("./core");
const BangumiPolicy = require("./bangumi-policy");

function requestRoute(url) {
  const target = new URL(url);
  return { host: target.hostname, path: target.pathname.replace(/(\/users?\/)[^/]+/g, "$1{user}") };
}

function createBangumiTransport(request, { log = () => {}, getTimeout = () => 30000, maxConcurrent = 2,
  retries = 1, delay = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  let sequence = 0, active = 0;
  const sessionId = crypto.randomUUID();
  const waiting = [], inFlight = new Map();
  const acquire = async () => { if (active >= maxConcurrent) await new Promise(resolve => waiting.push(resolve)); else active++; };
  const release = () => { if (waiting.length) waiting.shift()(); else active--; };
  const writeLog = (event, fields) => { try { Promise.resolve(log(event, { sessionId, ...fields })).catch(() => {}); } catch {} };
  async function execute(options) {
    const method = (options.method || "GET").toUpperCase(), requestId = ++sequence;
    const route = requestRoute(options.url), queued = Date.now();
    writeLog("request.queued", { requestId, method, ...route, active, pending: waiting.length });
    await acquire();
    const queueMs = Date.now() - queued;
    try {
      for (let attempt = 1; ; attempt++) {
        const timeoutMs = options.timeout ?? getTimeout();
        writeLog("request.start", { requestId, method, ...route, attempt, queueMs, timeoutMs });
        let result;
        try { result = await request({ ...options, method, timeout: timeoutMs }); }
        catch { result = { failure: { code: "IPC_ERROR", phase: "dispatch" } }; }
        const info = { requestId, method, ...route, attempt, timeoutMs, queueMs, ...(result.metrics || result.failure || {}) };
        if (!result.failure) info.status = result.status;
        writeLog(result.failure ? "request.failed" : "request.completed", info);
        const code = result.failure?.code;
        const retryable = code && !["REDIRECT", "RESPONSE_TOO_LARGE", BangumiPolicy.CODE].includes(code) || [429, 500, 502, 503, 504].includes(result.status);
        if (method === "GET" && retryable && attempt <= retries) {
          const retryAfter = result.headers?.["retry-after"];
          const seconds = Number(retryAfter);
          const retryMs = retryAfter && Number.isFinite(seconds) ? Math.max(0, seconds * 1000)
            : Math.max(0, Date.parse(retryAfter) - Date.now()) || 0;
          if (retryMs > 5000) return result;
          writeLog("request.retry", { requestId, method, ...route, attempt, reason: code || `HTTP_${result.status}` });
          await delay(retryMs || 350);
          continue;
        }
        if (!result.failure) return result;
        if (code === BangumiPolicy.CODE) throw Object.assign(new LibraryError(BangumiPolicy.MESSAGE), { diagnosticCode: code });
        if (code === "REDIRECT") throw new LibraryError("Bangumi 返回重定向，已停止请求，请检查服务地址");
        if (code === "RESPONSE_TOO_LARGE") throw new LibraryError("响应超过 8 MiB，已停止");
        const error = new LibraryError(code === "TIMEOUT" ? "Bangumi 请求超时，请检查系统代理与网络；可启用调试日志定位阶段" : "Bangumi 网络连接或响应读取失败，请检查系统代理与网络后重试");
        error.diagnosticCode = code; throw error;
      }
      throw new LibraryError("Bangumi 请求过于频繁，请稍后重试");
    } finally { release(); }
  }
  const send = options => {
    let target;
    try { target = webUrl(options.url); } catch (e) { return Promise.reject(e); }
    const method = (options.method || "GET").toUpperCase();
    const publicTimeline = target.origin === "https://bgm.tv" && /^\/user\/[^/]+\/timeline$/.test(target.pathname) && method === "GET" &&
      [...target.searchParams].every(([key, value]) => key === "type" && value === "all" || key === "page" && /^[1-9]\d*$/.test(value)) &&
      !Object.keys(options.headers || {}).some(key => /^(authorization|cookie)$/i.test(key));
    if ((!["api.bgm.tv", "next.bgm.tv"].includes(target.hostname) && !publicTimeline) || target.protocol !== "https:") return Promise.reject(new LibraryError("Bangumi 请求地址无效"));
    if (BangumiPolicy.blocks(options)) return Promise.reject(Object.assign(new LibraryError(BangumiPolicy.MESSAGE), { diagnosticCode: BangumiPolicy.CODE }));
    const key = method === "GET" ? crypto.createHash("sha256").update(JSON.stringify([options.url, options.headers, options.timeout])).digest("hex") : null;
    if (key && inFlight.has(key)) { writeLog("request.joined", { method, ...requestRoute(options.url) }); return inFlight.get(key); }
    const promise = execute(options).finally(() => { if (key) inFlight.delete(key); });
    if (key) inFlight.set(key, promise);
    return promise;
  };
  send.sessionId = sessionId;
  return send;
}

module.exports = { createBangumiTransport, requestRoute };
