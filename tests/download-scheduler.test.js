"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const M = require("../download-model"),
  S = require("../download-scheduler"),
  T = value => Date.parse(value);
function dataFor(dates, group = "ANi") {
  const data = M.empty();
  dates.forEach((publishedAt, i) => {
    const r = M.resource({
      title: `[${group}] 作品 - ${String(i + 1).padStart(2, "0")} [1080P]`,
      downloadUrl: `https://mikanani.me/Download/${(i + 1).toString(16).padStart(40, "0")}.torrent`,
      workId: "1",
      workName: "作品",
      publishedAt,
      publicationSource: "rss",
      fromRss: true
    });
    M.merge(data, [r], "E:\\Downloads");
  });
  data.works["1"].rules.enabled = true;
  return data;
}
const friday = ["2026-10-09T16:00:00+08:00", "2026-10-16T16:03:00+08:00", "2026-10-23T15:58:00+08:00"];
test("发布时间保留来源时区，支持RSS小数秒和作品页分钟，拒绝无效日期", () => {
  assert.equal(M.publicationDate("2026-10-29T20:30:55.150939"), "2026-10-29T12:30:55.150Z");
  assert.equal(M.publicationDate("2026/10/29 20:30"), "2026-10-29T12:30:00.000Z");
  assert.equal(M.publicationDate("2026-10-29T12:30:00Z"), "2026-10-29T12:30:00.000Z");
  for (const value of [null, "unknown", "2026-02-30T12:00:00", "2026-10-29T25:00:00", "2026-13-01T00:00:00"])
    assert.equal(M.publicationDate(value), null);
});
test("作品页不能覆盖RSS更精确的时间，来源未变不产生资源更新", () => {
  const data = dataFor(friday),
    old = data.resources[Object.keys(data.resources)[0]],
    incoming = { ...old, publishedAt: "2026-10-09T08:00:00.000Z", publicationSource: "work-page" };
  assert.equal(M.changedItems(data, [incoming]).length, 0);
  M.merge(data, [incoming], "E:\\Downloads");
  assert.equal(data.resources[old.id].publicationSource, "rss");
});
test("跨周学习发布时间，窗口内每分钟，延迟降频；窗口外保留原周期", () => {
  const data = dataFor(friday),
    now = T("2026-10-30T15:50:00+08:00"),
    p = S.plan(data, now);
  assert.equal(p.models.length, 1);
  assert.equal(p.models[0].confidence, "high");
  assert.equal(p.models[0].episode, 4);
  assert.equal(p.models[0].expectedAt, T("2026-10-30T16:00:00+08:00"));
  assert.equal(p.mode, "watch");
  assert.equal(p.intervalMs, 60000);
  assert.equal(S.plan(data, T("2026-10-30T18:00:00+08:00")).intervalMs, 5 * 60000);
  assert.equal(S.plan(data, T("2026-10-30T23:00:00+08:00")).intervalMs, 30 * 60000);
  assert(S.plan(data, T("2026-10-30T15:00:00+08:00")).nextTransition < now);
});
test("新一集已发布后退出本期高频，V2及旧集重复发布不会提前退出", () => {
  const data = dataFor(friday),
    now = T("2026-10-30T16:02:00+08:00");
  assert.equal(
    M.resource({
      title: "[ANi] 作品 - 04v2 [1080P]",
      downloadUrl: `https://mikanani.me/Download/${"a".repeat(40)}.torrent`
    }).revision,
    "2"
  );
  const v2 = M.resource({
    title: "[ANi] 作品 - 03 [V2]",
    downloadUrl: `https://mikanani.me/Download/${"b".repeat(40)}.torrent`,
    workId: "1",
    workName: "作品",
    publishedAt: "2026-10-30T16:01:00+08:00",
    fromRss: true
  });
  M.merge(data, [v2], "E:\\Downloads");
  assert.equal(S.plan(data, now).mode, "watch");
  const next = M.resource({
    ...v2,
    title: "[ANi] 作品 - 04",
    downloadUrl: `https://mikanani.me/Download/${"c".repeat(40)}.torrent`
  });
  M.merge(data, [next], "E:\\Downloads");
  assert.equal(S.plan(data, now).mode, "normal");
  assert.equal(S.plan(data, now).models[0].episode, 5);
});
test("不会从首次发现时间猜发布时间；两集只低置信度、停更及不稳定间隔回退", () => {
  const now = T("2026-10-30T16:00:00+08:00"),
    data = dataFor(friday);
  Object.values(data.resources).forEach(r => delete r.publishedAt);
  assert.equal(S.plan(data, now).models.length, 0);
  assert.equal(S.plan(dataFor(friday.slice(1)), now).models[0].confidence, "low");
  assert.equal(S.plan(dataFor(friday.slice(1)), now).intervalMs, 5 * 60000);
  assert.equal(S.plan(dataFor(friday), T("2026-12-01T16:00:00+08:00")).models.length, 0);
  assert.equal(S.plan(dataFor([friday[0], friday[0], friday[0]]), now).models.length, 0);
  assert.equal(S.plan(dataFor(friday), now, { smart: false }).models.length, 0);
});
test("跨午夜按同一周相位学习，不把周日23点和周一0点视为相隔一周", () => {
  const data = dataFor(["2026-10-11T23:58:00+08:00", "2026-10-19T00:02:00+08:00", "2026-10-25T23:59:00+08:00"]),
    p = S.plan(data, T("2026-11-01T23:50:00+08:00"));
  assert.equal(p.models.length, 1);
  assert.equal(p.mode, "watch");
  assert.equal(p.intervalMs, 60000);
});
test("发布组与关键词限定学习来源，不混合其他发布组的时间", () => {
  const data = dataFor(friday),
    now = T("2026-10-30T16:00:00+08:00");
  for (const r of Object.values(dataFor(friday, "Other").resources)) {
    r.id = "d" + r.id.slice(1);
    data.resources[r.id] = r;
  }
  assert.equal(S.models(data, now).length, 1);
  assert.equal(S.models(data, now)[0].group, "ANi");
  data.works["1"].rules.include = "不存在";
  assert.equal(S.models(data, now).length, 0);
});
test("调度缓存原子保存并跨重启恢复退避，损坏缓存不当成下载数据", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ml-poll-"));
  assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + "ml-poll-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "poll.json"),
    cache = new S.PollCache(file);
  cache.reset("a".repeat(64));
  cache.data.retryUntil = Date.now() + 120000;
  await cache.save();
  const next = new S.PollCache(file);
  await next.load();
  assert.equal(next.data.retryUntil, cache.data.retryUntil);
  next.reset("b".repeat(64));
  assert.equal(next.data.retryUntil, undefined);
  await fs.writeFile(file, '{"version":1,"lastSuccessAt":"bad"}');
  const invalid = new S.PollCache(file);
  await invalid.load();
  assert.deepEqual(invalid.data, { version: 1 });
  assert(S.retryDelay("120", 1) >= 120000);
});
