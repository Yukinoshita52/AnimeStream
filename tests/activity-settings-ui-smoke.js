async function runActivitySettingsUiSmoke(plugin, doc) {
  const results = [], calls = [], T = plugin.timeline;
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const root = doc.createElement("div"); doc.body.appendChild(root);
  let account = T.newAccount({ id: 7, username: "alice", time_offset: 8 });
  account.events[1] = { id: 1, createdAt: Date.parse("2024-01-01T00:00:00Z") / 1000, cat: 4 };
  const host = {
    timeline: T, settings: { username: "alice" }, activityCache: { pausedUsers: {} }, panels: [],
    activityAccount: () => account, run: fn => fn(), syncAll() {}, openGuide() {}, notifyHistory() {},
    refreshActivity: options => calls.push(options?.full ? "full" : "refresh"), pauseActivity: () => calls.push("pause")
  };
  const update = () => plugin.notifyActivity.call(host);
  const buttons = () => [...root.querySelectorAll(".ml-activity-settings button")];
  try {
    plugin.renderLibraryActions(root, host);
    assert(root.querySelector(".ml-activity-settings").textContent.includes("本地 1 条 · 最早 2024-01-01"), "设置缺少历史状态");
    buttons().forEach(b => b.click()); assert(calls.join() === "refresh,full,pause", "维护操作绑定错误");
    results.push("维护入口、刷新、核对历史、暂停及本地历史状态");
    host.activityRunning = true; account.job = { pages: 3 }; update();
    assert(buttons()[0].disabled && buttons()[1].disabled && !buttons()[2].disabled, "运行中控件状态错误");
    assert(root.textContent.includes("本轮已保存 3 页"), "设置未随检查点更新");
    host.activityRun = { cancelled: true }; update();
    assert(buttons()[2].disabled && root.textContent.includes("正在暂停"), "暂停中仍能重复操作");
    results.push("运行状态实时更新、并发与重复暂停禁用");
    host.activityRunning = false; host.activityRun = null; account.paused = true; update();
    assert(buttons()[0].textContent === "继续补拉" && !buttons()[0].disabled && buttons()[2].disabled, "暂停后无法继续");
    buttons()[0].click(); assert(calls.at(-1) === "refresh", "继续未复用原检查点入口");
    results.push("暂停与继续补拉");
    host.activityError = "模拟网络错误，检查点已保留"; update();
    assert(root.querySelector(".ml-activity-error").textContent.includes("检查点") && root.textContent.includes("本地 1 条"), "错误或缓存信息丢失");
    host.activityCacheError = "缓存无法读取，原文件已保留"; update();
    assert(buttons().every(b => b.disabled), "损坏缓存仍可被维护操作覆盖");
    results.push("失败保留缓存信息，损坏缓存禁用维护操作");
    host.activityCacheError = ""; host.activityError = ""; host.settings.username = ""; account = null; update();
    assert(buttons().every(b => b.disabled), "无账号仍可请求");
    results.push("无账号禁用请求");
    root.empty(); update(); assert(host.activitySettingsViews.size === 0, "遗留已关闭设置的引用");
    results.push("关闭设置释放更新引用");
    return { passed: results.length, cases: results, realNetworkWrites: 0 };
  } finally { root.remove(); host.activitySettingsViews?.clear(); }
}
