"use strict";

const ACTION = "media-library";
const numericID = value => typeof value === "string" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

function parse(params) {
  if (!params || typeof params !== "object" || Object.keys(params).some(k => !["action", "vault", "uid", "subject", "event"].includes(k)) ||
    params.action != null && params.action !== ACTION || typeof params.vault !== "string" || !params.vault.trim() ||
    !numericID(params.uid) || !numericID(params.subject) || params.event != null && !numericID(params.event)) {
    throw new Error("核对链接格式不正确，请使用清单中的条目链接");
  }
  return { vault: params.vault, uid: Number(params.uid), subjectId: Number(params.subject), eventId: params.event == null ? null : Number(params.event) };
}

function create({ vault, uid, subjectId, eventId }) {
  const params = { vault, uid: String(uid), subject: String(subjectId), ...(eventId != null ? { event: String(eventId) } : {}) };
  parse(params);
  return `obsidian://${ACTION}?` + Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
}

module.exports = { ACTION, parse, create };
