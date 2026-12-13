"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { analyze, renderMarkdown, writeMarkdown } = require("../scripts/build-history-review");
const Links = require("../history-links");

function report() {
  const a = { id: 42, title: "动画 | [特别篇] <img> **", type: 2 }, b = { id: 43, title: "书籍", type: 1 };
  const event = (id, subjects) => ({ id, cat: 3, createdAt: 1700000000 + id * 60, detail: { version: 1, action: "看过", subjects } });
  const account = { uid: 7, offset: 8, complete: true, detailsVersion: 1, events: { 10: event(10, [a, b]), 11: event(11, [a]) } };
  const result = analyze(account, [{ fm: { bgm_id: 42, title: a.title, subject_type: 2 } }, { fm: { bgm_id: 43, title: b.title, subject_type: 1 } }], { edits: {} });
  return { ...result, generatedAt: "2026/10/25 12:00" };
}

test("Markdown 清单按作品去重、分类型，日期链接绑定同一胶囊中的具体作品", () => {
  const r = report(), text = renderMarkdown(r, { vaultName: "媒体 & 库" });
  const rows = text.split("\n").filter(line => line.startsWith("| 待核对 |"));
  assert.equal(rows.length, r.candidates); assert.equal(rows.length, 2);
  assert.match(text, /重点核对（1 部）/); assert.match(text, /书籍 · 其他候选（1 部）/);
  assert.match(text, /动画 \\\| \\\[特别篇\\\] &lt;img&gt; \\\*\\\*/);
  const targets = [...text.matchAll(/\]\((obsidian:\/\/media-library\?[^)]+)\)/g)].map(m => Links.parse(Object.fromEntries(new URL(m[1]).searchParams)));
  assert(targets.every(t => t.uid === 7 && t.vault === "媒体 & 库"));
  assert(targets.some(t => t.subjectId === 42 && t.eventId === 10));
  assert(targets.some(t => t.subjectId === 43 && t.eventId === 10));
  assert(targets.some(t => t.subjectId === 42 && t.eventId === 11));
  assert.equal(targets.filter(t => t.eventId === null).length, 2);
});

test("再次生成不能覆盖用户已填写的核对结果或备注", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ml-review-"));
  try {
    await fs.mkdir(path.join(root, "AnimeStream"));
    const file = await writeMarkdown(root, report());
    const edited = (await fs.readFile(file, "utf8")).replace("| 待核对 |", "| 已核对 |") + "\n我的核对备注\n";
    await fs.writeFile(file, edited, "utf8");
    await assert.rejects(writeMarkdown(root, report()), { code: "EEXIST" });
    assert.equal(await fs.readFile(file, "utf8"), edited);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
