"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const C = require("../core");
const rows = () => [
  { episode: { id: 11, sort: 14, type: 0 } }, { episode: { id: 12, sort: 15, type: 0 } },
  { episode: { id: 13, sort: 16, type: 0 } }, { episode: { id: 14, sort: 13.5, type: 1 } }, { episode: { id: 15, sort: 17, type: 0 } }
];
const remote = () => ({ status: "在看", score: 7, episodes: { 11: 2, 12: 0, 13: 1, 14: 0, 15: 2 } });
const expected = () => ({ 11: 2, 12: 0, 13: 1 });

test("单集想看、抛弃、撤销均独立计划，重复目标状态无写入", () => {
  for (const value of [0, 1, 2, 3]) {
    const plan = C.planImmediateAction(remote(), { kind: "episode", id: 12, value }, 0);
    assert.deepEqual(plan.episodeChanges, value === 0 ? [] : [{ id: 12, type: value }]);
    assert.deepEqual(plan.patch, {});
  }
  assert.throws(() => C.planImmediateAction(remote(), { kind: "episode", id: 12, value: 9 }, 0));
});
test("看到仅包括本篇截至目标，不含特别篇、不撤销后续已看", () => {
  const plan = C.planImmediateAction(remote(), { kind: "episode_until", id: 13 }, expected(), rows());
  assert.deepEqual(plan.episodeIds, [11, 12, 13]);
  assert.deepEqual(plan.episodeChanges, [{ id: 12, type: 2 }, { id: 13, type: 2 }]);
  assert.deepEqual(plan.patch, {});
  assert.throws(() => C.episodeRange(rows(), 14), /只有本篇/);
  assert.throws(() => C.episodeRange(rows(), 999));
});
test("范围中任一远端变化或章节增减都拒绝整批，已达成的看过允许幂等", () => {
  const value = remote(); value.episodes[12] = 3;
  assert.throws(() => C.planImmediateAction(value, { kind: "episode_until", id: 13 }, expected(), rows()), /已经变化/);
  value.episodes[12] = 2;
  assert.deepEqual(C.planImmediateAction(value, { kind: "episode_until", id: 13 }, expected(), rows()).episodeChanges, [{ id: 13, type: 2 }]);
  assert.throws(() => C.planImmediateAction(remote(), { kind: "episode_until", id: 13 }, { 12: 0, 13: 1 }, rows()), /范围已变化/);
  assert.throws(() => C.planImmediateAction(remote(), { kind: "episode_until", id: 13 }, expected(), rows().filter(r => r.episode.id !== 12)), /范围已变化/);
});
test("看到核对整个范围，重新合并只清除本次目标内的待回写", () => {
  const before = remote(), confirmed = remote(); confirmed.episodes[12] = 2; confirmed.episodes[13] = 2;
  const action = { kind: "episode_until", id: 13 };
  assert.equal(C.actionMatches(before, action, [11, 12, 13]), false);
  assert.equal(C.actionMatches(confirmed, action, [11, 12, 13]), true);
  assert.equal(C.actionMatches(confirmed, action, []), false);
  const result = C.rebaseImmediateAction({ status: "在看", score: 9, watched_episode_ids: [11] }, before, confirmed, action, [11, 12, 13]);
  assert.deepEqual(C.watchedIds(result.merged.episodes), [11, 12, 13]);
  assert.equal(result.merged.score, 9); assert.equal(result.baseline.score, 7);
  assert.equal(result.baseline.episodes[15], 2); assert.equal(result.state, "待回写");
});
test("客户端发送完整章节枚举，只有撤销调用网页兼容接口", async () => {
  const requests = [];
  const client = new C.BangumiClient("alice", "fake", async req => { requests.push(req); return { status: req.method === "PATCH" ? 204 : 200, text: req.method === "PATCH" ? "" : '{"code":200}' }; });
  await client.write(42, { patch: {}, episodeChanges: [0, 1, 2, 3].map((type, i) => ({ id: 100 + i, type })) });
  assert.deepEqual(requests.filter(r => r.method === "PATCH").map(r => JSON.parse(r.body)), [0, 1, 2, 3].map((type, i) => ({ episode_id: [100 + i], type })));
  assert.equal(requests.filter(r => r.url.includes("/status/remove")).length, 1);
});
