"use strict";

// Product invariant: existing Bangumi activity capsules are never edited or removed.
// Local history corrections must stay in HistoryStore, independently of credentials.
const CODE = "BANGUMI_ACTIVITY_READ_ONLY";
const MESSAGE = "插件约定禁止删除或修改 Bangumi 远端活动，活动修正仅在本地生效";

function blocks({ url, method = "GET" }) {
  let target;
  try { target = new URL(url); } catch { return false; }
  if (!["bgm.tv", "bangumi.tv", "chii.in"].some(host => target.hostname === host || target.hostname.endsWith("." + host))) return false;
  method = String(method).toUpperCase();
  // No current collection / progress operation needs DELETE. Block it at the boundary.
  if (method === "DELETE") return true;
  let pathname = target.pathname;
  try { for (let i = 0; i < 4; i++) { const decoded = decodeURIComponent(pathname); if (decoded === pathname) break; pathname = decoded; } }
  catch { return true; }
  pathname = pathname.replace(/\\/g, "/");
  const resource = pathname.replace(/\/users?\/[^/]+(?=\/|$)/g, "/users/{user}");
  if (!/(?:^|\/)timeline(?:\/|$)/i.test(resource)) return false;
  if (!["GET", "HEAD"].includes(method)) return true;
  // Deny legacy GET deletion links and unknown query actions as well as API writes.
  if (/^\/p1\/users\/[^/]+\/timeline\/?$/.test(pathname)) {
    return ![...target.searchParams].every(([key, value]) => ["limit", "until"].includes(key) && /^[1-9]\d*$/.test(value));
  }
  if (/^\/user\/[^/]+\/timeline\/?$/.test(pathname)) {
    return ![...target.searchParams].every(([key, value]) => key === "type" && value === "all" || key === "page" && /^[1-9]\d*$/.test(value));
  }
  return true;
}

module.exports = { blocks, CODE, MESSAGE };
