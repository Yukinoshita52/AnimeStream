async function runBroadcastSettingsUiSmoke(plugin, doc) {
  const results = [], calls = [], root = doc.createElement("div"); doc.body.appendChild(root);
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const host = { panels: [], broadcast: { data: { updatedAt: 0 }, loading: false, error: "" },
    run: fn => fn(), syncAll() {}, openGuide() {}, refreshBroadcast: options => calls.push(options) };
  const update = () => plugin.notifyBroadcast.call(host);
  const button = () => root.querySelector(".ml-broadcast-settings button");
  try {
    plugin.renderLibraryActions(root, host);
    assert(root.querySelector(".ml-broadcast-settings").textContent.includes("尚无本地放送缓存"), "缺少初始状态");
    assert(root.querySelector(".ml-broadcast-settings a").href === "https://bgm.tv/calendar", "来源链接错误");
    button().click(); assert(calls.length === 1 && calls[0].force, "未强制刷新");
    results.push("设置包含刷新、官方来源及初始缓存状态");
    host.broadcastRefreshing = true; update();
    assert(button().disabled && button().textContent === "刷新中…", "读取本地收藏时未禁用");
    host.broadcastRefreshing = false; host.broadcast.loading = true; update();
    assert(button().disabled, "请求期间仍可重复点击");
    results.push("本地读取和远程请求期间禁用重复刷新");
    host.broadcast.loading = false; host.broadcast.data.updatedAt = Date.parse("2026-10-24T17:00:00Z"); host.broadcast.error = "模拟网络超时"; update();
    assert(!button().disabled && root.textContent.includes("2026/10/25") && root.textContent.includes("已有缓存保留"), "错误或缓存时间未更新");
    host.broadcast.error = ""; update(); assert(!root.textContent.includes("模拟网络超时"), "恢复后残留错误");
    results.push("UTC+8 更新时间、失败缓存保留和恢复状态");
    root.empty(); update(); assert(host.broadcastSettingsViews.size === 0, "已关闭设置引用没有释放");
    results.push("关闭设置释放更新引用");
    return { passed: results.length, results, realNetworkWrites: 0 };
  } finally { root.remove(); host.broadcastSettingsViews?.clear(); }
}
