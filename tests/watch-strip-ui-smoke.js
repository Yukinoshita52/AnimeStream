async function runWatchStripUiSmoke(plugin, doc) {
  const results = [], root = doc.createElement("div"), C = plugin.core;
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms || 0));
  const today = new Date(Date.now() + 8 * 3600000).getUTCDay() || 7;
  const entries = [
    { fm: { bgm_id: 1, title: "较早收藏", subject_type: 2, status: "在看", episodes_total: 12, watched_episodes: 3, watched_episode_ids: [11, 12, 13, 91, 92], collection_updated_at: "2026-01-01T00:00:00Z" } },
    { fm: { bgm_id: 2, title: "今天更新", subject_type: 2, status: "在看", episodes_total: 12, watched_episodes: 12, collection_updated_at: "2025-01-01T00:00:00Z" } },
    { fm: { bgm_id: 3, title: "在听的专辑", subject_type: 3, status: "在听", episodes_total: 10, watched_episodes: 2 } },
    { fm: { bgm_id: 4, title: "看过的不进追番", subject_type: 2, status: "看过", episodes_total: 12, watched_episodes: 12 } },
    { fm: { bgm_id: 5, title: "进行中的书", subject_type: 1, status: "在读", chapters_read: 3 } },
    { fm: { bgm_id: 6, title: "有新集未看", subject_type: 2, status: "在看", episodes_total: 12, watched_episodes: 1, watched_episode_ids: [601],
      episode_airdates: { 601: "2020-01-01", 602: "2020-01-08", 603: "2999-01-01" }, collection_updated_at: "2024-01-01T00:00:00Z" } }
  ];
  const episodes = {
    1: [1, 2, 3, 4, 5].map(n => ({ type: n === 1 || n === 3 ? 2 : 0, episode: { id: 10 + n, type: 0, sort: n } })).concat([{ type: 2, episode: { id: 91, type: 1, sort: 1 } }]),
    2: Array.from({ length: 12 }, (_, i) => ({ type: 2, episode: { id: 200 + i, type: 0, sort: i + 1 } })),
    6: [601, 602, 603].map((id, i) => ({ type: i ? 0 : 2, episode: { id, type: 0, sort: i + 1 } }))
  };
  const writes = [], notices = [];
  const fake = { core: C, panels: new Set(), busy: false, notes: async () => entries, manifest: { id: "media-library" },
    notify: (text, error) => notices.push({ text, error }),
    broadcastUi: plugin.broadcastUi, broadcast: { data: { version: 1, updatedAt: Date.now(), calendar: [{ id: 2, weekday: today }, { id: 1, weekday: today % 7 + 1 }], details: [] } },
    refreshBroadcast: async () => {},
    loadSubjectDetail: async id => ({ note: entries.find(n => n.fm.bgm_id === id), episodes: episodes[id] || [] }),
    applyBangumiAction: async (id, action, expected) => { writes.push({ id, action, expected }); }
  };
  root.classList.add("ml-library-view"); root.style.cssText = "position:fixed;left:-10000px;top:0;width:1100px;height:700px"; doc.body.append(root);
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  const card = id => root.querySelector(`.ml-watch-card[data-subject-id="${id}"]`);
  try {
    await panel.mount(); await tick();
    const ids = [...root.querySelectorAll(".ml-watch-card")].map(el => Number(el.dataset.subjectId));
    assert(ids.join() === "6,2,1,3", `追番条成员或排序错误：${ids.join()}`);
    assert(card(2).querySelector(".ml-watch-air").textContent === "今天更新" && card(1).querySelector(".ml-watch-count").textContent === "3 / 12", "放送星期或本篇进度错误（不应计入特别篇）");
    assert(card(2).querySelector(".ml-watch-next").disabled && !card(1).querySelector(".ml-watch-next").disabled, "+1 可用性错误");
    assert(card(3).querySelector(".ml-watch-next").getAttribute("aria-label").includes("下一曲标记为听过"), "音乐的 +1 标签错误");
    results.push("只收进行中且有章节的作品，有新集未看排最前，其次今天更新，进度只算本篇，音乐使用听过");
    card(1).querySelector(".ml-watch-next").click(); await tick(10);
    assert(writes.length === 1 && writes[0].action.id === 14 && writes[0].action.value === 2 && writes[0].expected === 0, "+1 没有标记最后已看之后的下一话");
    results.push("+1 标记最后已看之后的下一话，不回填前面的空缺");
    episodes[1].find(r => r.episode.id === 14).type = 2; episodes[1].find(r => r.episode.id === 15).type = 2;
    card(1).querySelector(".ml-watch-next").click(); await tick(10);
    assert(writes.length === 1 && notices.at(-1)?.error && notices.at(-1).text.includes("最后一话"), "看到最后一话后仍写入或未提示");
    results.push("已看到最后一话时提示且不写入");
    const order = () => [...root.querySelectorAll(".ml-watch-card")].map(el => el.dataset.subjectId).join();
    const original = fake.applyBangumiAction;
    fake.applyBangumiAction = async () => { throw new C.LibraryError("模拟保存失败"); };
    card(6).querySelector(".ml-watch-next").click(); await tick(200);
    assert(order() === "6,2,1,3" && entries[5].fm.watched_episode_ids.join() === "601", `保存失败后排序或进度被改动：${order()}`);
    results.push("观看状态保存失败时不后移卡片");
    fake.applyBangumiAction = async (id, action) => {
      writes.push({ id, action });
      const note = entries.find(n => n.fm.bgm_id === id);
      note.fm = { ...note.fm, watched_episode_ids: [...note.fm.watched_episode_ids, action.id], watched_episodes: note.fm.watched_episodes + 1 };
      await panel.refresh(id, { note });
    };
    card(6).querySelector(".ml-watch-next").click(); await tick(200);
    assert(writes.at(-1)?.action.id === 602 && order() === "2,1,6,3", `看完已更新集数后未后移：${order()}`);
    results.push("看完已到首播日的集数后自动后移，未来集数不算新集");
    entries[5].fm = { ...entries[5].fm, watched_episode_ids: [601], watched_episodes: 1 };
    await panel.refresh(6, { note: entries[5] }); await tick(200);
    assert(order() === "6,2,1,3", `撤销看过后未回到优先组：${order()}`);
    results.push("撤销看过后重新回到优先组");
    fake.applyBangumiAction = original;
    let detailLoads = 0; const loadDetail = fake.loadSubjectDetail;
    fake.loadSubjectDetail = async id => { detailLoads++; return loadDetail(id); };
    const before = card(6);
    doc.defaultView.dispatchEvent(new Event("focus")); await tick(200);
    assert(card(6) === before, "日期未变时回到窗口不应重画追番栏");
    panel.watchDay = "2000-01-01";
    doc.defaultView.dispatchEvent(new Event("focus")); await tick(200);
    assert(card(6) && card(6) !== before && panel.watchDay !== "2000-01-01" && detailLoads === 0, "跨日回到窗口未按本地数据重排或发起了请求");
    results.push("跨日回到窗口时按本地数据重排追番栏，不请求网络");
    card(1).querySelector(".ml-watch-title").click(); await tick();
    assert(panel.selectedId === 1, "点击追番标题未进入详情");
    results.push("点击追番卡片进入详情");
  } finally {
    panel.dispose(); root.remove();
  }
  if (panel.watchDayCleanup !== null) throw new Error("关闭面板后跨日监听未清理");
  results.push("关闭面板后清理跨日监听");
  return { passed: results.length, results, realNetworkWrites: 0 };
}
