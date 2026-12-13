"use strict";

function render(el, plugin, { Setting }) {
  new Setting(el).setName("刷新收藏").setDesc("读取 Bangumi 收藏、标签、吐槽与进度，保留尚未提交的本地修改。")
    .addButton(b => b.setButtonText("刷新收藏").onClick(() => plugin.run(() => plugin.syncAll(false))));
  new Setting(el).setName("同步本地修改").setDesc("提交本地待同步的进度与评分，并核对远端结果。")
    .addButton(b => b.setButtonText("同步本地修改").onClick(() => plugin.run(() => plugin.syncAll(true))));
  new Setting(el).setName("使用指南").setDesc("查看收藏、章节菜单、放送和连接排查的操作步骤。")
    .addButton(b => b.setButtonText("打开指南").onClick(() => plugin.openGuide()));
  if (typeof plugin.activityAccount === "function" && typeof plugin.refreshActivity === "function") renderActivity(el, plugin, Setting);
  if (plugin.broadcast && typeof plugin.refreshBroadcast === "function") renderBroadcast(el, plugin, Setting);
}

// 设置页分组用：同步操作、资料（时光机与放送）、帮助各自渲染到对应分组。
function renderSync(el, plugin, { Setting }) {
  new Setting(el).setName("立即同步").setDesc("刷新只读取 Bangumi，保留本地未提交的修改；提交会把本地修改写回 Bangumi 并核对结果。")
    .addButton(b => b.setButtonText("刷新收藏").onClick(() => plugin.run(() => plugin.syncAll(false))))
    .addButton(b => b.setButtonText("提交本地修改").setCta().onClick(() => plugin.run(() => plugin.syncAll(true))));
}
function renderData(el, plugin, { Setting }) {
  if (plugin.broadcast && typeof plugin.refreshBroadcast === "function") renderBroadcast(el, plugin, Setting);
  if (typeof plugin.activityAccount === "function" && typeof plugin.refreshActivity === "function") renderActivity(el, plugin, Setting);
}
function renderGuide(el, plugin, { Setting }) {
  new Setting(el).setName("使用指南").setDesc("收藏、章节、放送、下载和连接排查的操作步骤。")
    .addButton(b => b.setButtonText("打开指南").onClick(() => plugin.openGuide()));
}

function renderBroadcast(el, plugin, Setting) {
  const root = el.createDiv({ cls: "ml-broadcast-settings" });
  const row = new Setting(root).setName("每日放送");
  let refresh;
  row.addButton(b => { refresh = b; b.onClick(() => plugin.refreshBroadcast({ force: true })); });
  const source = root.createEl("a", { text: "Bangumi 放送表 ↗", href: "https://bgm.tv/calendar", attr: { target: "_blank", rel: "noopener noreferrer" } });
  source.title = "放送星期的数据来源";
  const update = () => {
    const service = plugin.broadcast, loading = service.loading || plugin.broadcastRefreshing;
    refresh.setButtonText(loading ? "刷新中…" : "刷新放送表").setDisabled(loading);
    const parts = ["按 Bangumi 官方放送星期匹配本地在看动画。"];
    if (service.data.updatedAt) parts.push(`上次更新 ${new Date(service.data.updatedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}（UTC+8）`);
    else parts.push("尚无本地放送缓存");
    if (service.error) parts.push(`${service.error}${service.data.updatedAt ? "；已有缓存保留" : ""}`);
    row.setDesc(parts.join("\n"));
  };
  plugin.broadcastSettingsViews ||= new Set();
  for (const view of plugin.broadcastSettingsViews) if (!view.el.isConnected) plugin.broadcastSettingsViews.delete(view);
  plugin.broadcastSettingsViews.add({ el: root, update });
  update();
}

function renderActivity(el, plugin, Setting) {
  const root = el.createDiv({ cls: "ml-activity-settings" });
  const row = new Setting(root).setName("时光机活动");
  let refresh, full, pause;
  row.addButton(b => { refresh = b; b.onClick(() => plugin.refreshActivity()); });
  row.addButton(b => { full = b; b.setButtonText("核对全部历史").onClick(() => plugin.refreshActivity({ full: true })); });
  row.addButton(b => { pause = b; b.setButtonText("暂停").onClick(() => plugin.pauseActivity()); });
  const update = () => {
    const account = plugin.activityAccount(), running = plugin.activityRunning;
    const paused = account?.paused || plugin.activityCache?.pausedUsers?.[plugin.settings.username] === true;
    const blocked = !plugin.settings.username || !!plugin.activityCacheError;
    refresh.setButtonText(running ? "刷新中…" : paused || account?.job ? "继续补拉" : "刷新活动").setDisabled(blocked || running);
    full.setDisabled(blocked || running);
    pause.setButtonText(paused ? "已暂停" : "暂停").setDisabled(blocked || paused || !!plugin.activityRun?.cancelled);
    const events = Object.values(account?.events || {});
    const oldest = events.length ? plugin.timeline.dayKey(events.reduce((min, e) => Math.min(min, e.createdAt), Infinity), account.offset) : "";
    const parts = [events.length ? `本地 ${events.length.toLocaleString()} 条 · 最早 ${oldest}` : "尚无本地活动"];
    if (account && account.detailsVersion !== plugin.timeline.DETAILS_VERSION) parts.push(`详情已补全 ${events.filter(e => e.detail).length.toLocaleString()} 条`);
    if (running) parts.push(plugin.activityRun?.cancelled ? "正在暂停" : `正在读取${account?.job?.pages ? `，本轮已保存 ${account.job.pages} 页` : ""}`);
    else if (paused) parts.push("已暂停自动刷新，可继续补拉");
    else if (account?.job) parts.push("检查点已保存，可继续补拉");
    else if (account?.complete) parts.push("已补齐可读取的历史");
    if (account?.lastSyncedAt) parts.push(`上次完成 ${new Date(account.lastSyncedAt).toLocaleString("zh-CN")}`);
    row.setDesc(parts.join("；"));
    root.querySelector(".ml-activity-error")?.remove();
    const error = plugin.activityCacheError || plugin.activityError;
    if (error) root.createDiv({ cls: "ml-activity-error", text: error, attr: { role: "status" } });
  };
  plugin.activitySettingsViews ||= new Set();
  for (const view of plugin.activitySettingsViews) if (!view.el.isConnected) plugin.activitySettingsViews.delete(view);
  plugin.activitySettingsViews.add({ el: root, update });
  update();
}
module.exports = { render, renderSync, renderData, renderGuide };
