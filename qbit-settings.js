"use strict";

function renderSettings(el, plugin, { Setting, SecretComponent }) {
  const root = el.createDiv({ cls: "ml-qbit-settings" });
  root.createEl("h4", { text: "qBittorrent", cls: "ml-settings-sub" });
  // 低频设置收进折叠区，渲染完成后移到下载组末尾。
  const more = root.createEl("details", { cls: "ml-settings-fold" });
  more.createEl("summary", { text: "更多下载设置：连接超时、发布检查、检查周期、RSS 网络" });
  const invalidate = async (key, value) => {
    plugin.settings[key] = value;
    plugin.state.qbitCheck = null;
    plugin.qbitConnectionError = "";
    if (plugin.rssDownloads) plugin.rssDownloads.status = null;
    if (plugin.downloads) plugin.downloads.authBlocked = false;
    await plugin.save();
    plugin.notifyQbitSettings();
  };
  new Setting(root)
    .setName("Web UI 地址")
    .setDesc("填写 qBittorrent 选项 → WebUI 中的地址与端口。")
    .addText(input =>
      input
        .setPlaceholder("http://127.0.0.1:8080")
        .setValue(plugin.settings.qbitUrl || "")
        .onChange(value => invalidate("qbitUrl", value.trim()))
    );
  const credentials = root.createDiv({ cls: "ml-qbit-credentials" });
  const renderCredentials = () => {
    credentials.empty();
    const api = plugin.settings.qbitAuthMode === "api-key",
      key = api ? "qbitApiKeySecret" : "qbitSecret";
    if (!api)
      new Setting(credentials)
        .setName("Web UI 用户名")
        .addText(input =>
          input.setValue(plugin.settings.qbitUsername || "").onChange(value => invalidate("qbitUsername", value.trim()))
        );
    new Setting(credentials)
      .setName(api ? "API 密钥" : "Web UI 密码")
      .setDesc(
        api
          ? "适用于 5.2+。在客户端的 WebUI 选项中生成，密钥保存在 Obsidian 钥匙串。"
          : "选择钥匙串中保存的 Web UI 密码。"
      )
      .addComponent(container =>
        new SecretComponent(plugin.app, container)
          .setValue(plugin.settings[key] || "")
          .onChange(value => invalidate(key, value || ""))
      );
  };
  const mode = new Setting(root).setName("认证方式").addDropdown(dropdown =>
    dropdown
      .addOptions({ "api-key": "API 密钥（5.2+）", password: "用户名与密码" })
      .setValue(plugin.settings.qbitAuthMode || "password")
      .onChange(async value => {
        await invalidate("qbitAuthMode", value);
        renderCredentials();
      })
  );
  root.insertBefore(mode.settingEl, credentials);
  renderCredentials();
  new Setting(more).setName("连接超时").addDropdown(dropdown =>
    dropdown
      .addOptions({ 5: "5 秒", 10: "10 秒", 30: "30 秒", 60: "60 秒" })
      .setValue(String(plugin.settings.qbitTimeoutSeconds || 10))
      .onChange(value => invalidate("qbitTimeoutSeconds", Number(value)))
  );
  new Setting(more).setName("插件下载根目录").setDesc(plugin.settings.downloadRoot || "AnimeStream");
  const status = new Setting(root).setName("连接测试");
  let test;
  status.addButton(button => {
    test = button;
    button.setButtonText("测试连接").onClick(() => plugin.run(() => plugin.testQbitConnection()));
  });
  const update = () => {
    test.setDisabled(!!plugin.qbitConnecting).setButtonText(plugin.qbitConnecting ? "测试中…" : "测试连接");
    const result = plugin.state.qbitCheck,
      current = result?.settings === plugin.qbitSettingsIdentity();
    const lines = ["只读取版本和任务状态，不添加下载、不改客户端设置。"];
    if (current)
      lines.push(
        `${plugin.qbitConnectionError || plugin.qbitConnecting ? "上次成功" : "已连接"} ${result.version} · Web API ${result.apiVersion} · ${result.torrentCount} 个任务 · ${result.feedCount} 个订阅源 · ${result.ruleCount} 条规则`,
        `上次验证 ${new Date(result.checkedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}`
      );
    if (plugin.qbitConnectionError) lines.push(plugin.qbitConnectionError);
    status.setDesc(lines.join("\n"));
  };
  plugin.qbitSettingsViews ||= new Set();
  for (const view of plugin.qbitSettingsViews) if (!view.el.isConnected) plugin.qbitSettingsViews.delete(view);
  plugin.qbitSettingsViews.add({ el: root, update });
  update();
  renderUpgrade(root, plugin, { Setting });
  renderRss(root, plugin, { Setting, SecretComponent }, more);
  root.append(more);
}

// qBittorrent 增强版的版本检查与一键升级（Windows 安装版）；macOS 等只检查版本。
function renderUpgrade(root, plugin, { Setting }) {
  const up = plugin.qbitUpgrade;
  if (!up) return;
  const row = new Setting(root).setName("qBittorrent 版本");
  const pill = row.controlEl.createSpan({ cls: "ml-upgrade-pill" });
  let skip, main;
  row.addButton(b => { skip = b; b.setButtonText("跳过此版本").onClick(() => plugin.run(() => up.skip())); });
  row.addButton(b => { main = b; b.onClick(() => act()); });
  const day = iso => iso ? new Date(iso).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", month: "long", day: "numeric" }) : "日期未知";
  const open = url => window.open(url);
  const act = () => {
    const kind = up.status().kind, latest = up.state.latest;
    if (kind === "waiting" || kind === "unsupported" || kind === "no-asset") return open(latest?.url || "https://github.com/c0re100/qBittorrent-Enhanced-Edition/releases");
    if (kind === "download") return plugin.run(() => up.download());
    if (kind === "ready") return confirmUpgrade(plugin);
    return plugin.run(() => up.check());
  };
  const update = () => {
    const kind = up.status().kind, { current, latest, checkedAt } = up.state, v = latest?.version;
    const desc = {
      unknown: "还没有检查过。检查会读取当前客户端版本和增强版发行页，不会下载或修改任何东西。",
      latest: `当前 ${current}，最新正式版 ${v}。${checkedAt ? `${new Date(checkedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })} 检查。` : ""}`,
      skipped: `已跳过 ${v}，当前 ${current}。之后有更新的版本时会再提示。`,
      waiting: `可升级到 ${v}（${day(latest?.publishedAt)}发布）。发布满 3 天后才提醒升级，避开当天的紧急修复。`,
      download: `可升级到 ${v}（${day(latest?.publishedAt)}发布）。先下载安装包并核对 SHA-256。`,
      ready: `安装包已下载并核对 SHA-256，可以升级到 ${v}。`,
      unsupported: `当前 ${current}，最新 ${v}。自动升级目前只支持 Windows 安装版，请从发行页手动下载。`,
      "no-asset": `当前 ${current}，最新 ${v}。这个版本没有与当前构建对应的 Windows 安装包${up.state.libtorrent?.startsWith("2.1.") ? "（当前是 libtorrent 2.1 构建）" : ""}，请从发行页手动处理。`
    }[kind];
    row.setDesc([desc, up.error].filter(Boolean).join("\n"));
    pill.textContent = { latest: "已是最新", waiting: "新版本", download: "新版本", ready: "待升级" }[kind] || "";
    pill.className = `ml-upgrade-pill${kind === "latest" ? " is-ok" : ["waiting", "download", "ready"].includes(kind) ? " is-new" : ""}`;
    pill.hidden = !pill.textContent;
    skip.buttonEl.hidden = !["waiting", "download", "ready"].includes(kind);
    const label = { waiting: "查看更新说明", unsupported: "打开发行页", "no-asset": "打开发行页", download: "下载并校验", ready: "升级…" }[kind] || "检查更新";
    main.setButtonText(up.busy ? { check: "检查中…", download: "下载中…", upgrade: "升级中…" }[up.busy] : label).setDisabled(!!up.busy);
    main.buttonEl.classList.toggle("mod-cta", ["download", "ready"].includes(kind) && !up.busy);
    skip.setDisabled(!!up.busy);
  };
  new Setting(root).setName("空闲时提醒升级").setDesc("有新版本且客户端空闲（03:00–06:00 之间连续 30 分钟没有下载）时提醒你升级。")
    .addToggle(t => t.setValue(plugin.settings.qbitUpgradeReminder !== false).onChange(async value => {
      plugin.settings.qbitUpgradeReminder = value; await plugin.save();
    }));
  plugin.qbitSettingsViews ||= new Set();
  plugin.qbitSettingsViews.add({ el: row.settingEl, update });
  update();
}

// 升级确认：先做只读的空闲检查，逐项列出结果；有阻止项时不能开始。
function confirmUpgrade(plugin) {
  const up = plugin.qbitUpgrade, Modal = plugin.Modal;
  if (!Modal) { plugin.notify?.("无法打开升级确认窗口，请重载插件后再试", true); return; }
  if (up.confirming) return;
  up.confirming = true;
  class UpgradeModal extends Modal {
    async onOpen() {
      this.setTitle(`升级 qBittorrent 到 ${up.state.latest.version}`);
      this.modalEl.addClass("ml-cel");
      const body = this.contentEl.createDiv({ cls: "ml-upgrade-modal" });
      const checks = body.createDiv({ cls: "ml-upgrade-checks", text: "正在检查客户端状态…" });
      const steps = body.createEl("ol");
      for (const text of ["记录任务清单、手动暂停和做种限制", "让 qBittorrent 正常退出，等它保存任务", "运行安装程序（Windows 会弹出管理员权限确认）", "重新启动 qBittorrent，核对版本和任务"]) steps.createEl("li", { text });
      body.createDiv({ cls: "ml-upgrade-warn", text: "需要你在 Windows 的权限确认框里点“是”。点“否”或安装失败时，会用原来的版本重新启动，任务和设置不变。" });
      const actions = body.createDiv({ cls: "ml-upgrade-actions" });
      const cancel = actions.createEl("button", { text: "取消" });
      cancel.addEventListener("click", () => this.close());
      const start = actions.createEl("button", { text: "开始升级", cls: "mod-cta" });
      start.disabled = true;
      start.addEventListener("click", () => {
        if (plugin.busy || up.busy) { checks.createDiv({ cls: "ml-upgrade-check is-block", text: "插件正在处理其他操作，请稍后再点“开始升级”" }); return; }
        this.close(); plugin.run(() => up.upgrade());
      });
      try {
        const result = await up.preflight();
        checks.empty();
        const line = (mark, text, cls) => { const row = checks.createDiv({ cls: `ml-upgrade-check ${cls}` }); row.createSpan({ text: mark, attr: { "aria-hidden": "true" } }); row.createSpan({ text }); };
        if (result.ok) line("✓", "没有正在下载、校验或移动的任务，插件下载也没有在运行", "is-ok");
        for (const text of result.blocks) line("✕", text, "is-block");
        for (const text of result.notes) line("!", text, "is-note");
        start.disabled = !result.ok;
      } catch (e) { checks.setText(e?.message || "无法读取客户端状态，请检查 qBittorrent 连接"); }
    }
    onClose() { this.contentEl.empty(); up.confirming = false; }
  }
  new UpgradeModal(plugin.app).open();
}

function renderRss(root, plugin, { Setting, SecretComponent }, more = root) {
  root.createEl("h4", { text: "蜜柑订阅", cls: "ml-settings-sub" });
  new Setting(root)
    .setName("个人 RSS 地址")
    .setDesc("在钥匙串中保存完整订阅地址，用于发现作品和资源；下载范围、目录和名称在看板的下载管理页设置。")
    .addComponent(container =>
      new SecretComponent(plugin.app, container)
        .setValue(plugin.settings.mikanRssSecret || "")
        .onChange(async value => {
          plugin.settings.mikanRssSecret = value || "";
          if (plugin.rssDownloads) plugin.rssDownloads.status = null;
          await plugin.save();
          plugin.notifyQbitSettings();
        })
    );
  const { resourceRoot } = require("./download-model");
  const defaultFolder = resourceRoot({ downloadRoot: plugin.settings.downloadRoot });
  const folderSetting = new Setting(root)
    .setName("资源保存目录")
    .setDesc(resourceRoot(plugin.settings))
    .addText(text => {
      text.setPlaceholder(defaultFolder).setValue(plugin.settings.resourceFolder || "");
      text.inputEl.addEventListener("change", () => {
        if (plugin.busy) { text.setValue(plugin.settings.resourceFolder || ""); return plugin.run(async () => {}); }
        return plugin.run(async () => {
        const value = text.getValue().trim();
        if (value && (/[\r\n\0]/.test(value) || !require("./download-folders").isAbsoluteFolder(value, process.platform))) {
          text.setValue(plugin.settings.resourceFolder || "");
          throw new (require("./core").LibraryError)("资源保存目录必须是绝对路径");
        }
        plugin.settings.resourceFolder = value;
        if (plugin.rssDownloads) plugin.rssDownloads.status = null;
        await plugin.save();
        folderSetting.setDesc(resourceRoot(plugin.settings));
        plugin.notifyQbitSettings();
        });
      });
    })
    .addButton(button =>
      button.setButtonText("打开目录").onClick(() =>
        plugin.run(async () => {
          const folder = plugin.rssDownloads.destination;
          await require("node:fs/promises").mkdir(folder, { recursive: true });
          if (await require("electron").shell.openPath(folder)) throw new Error("无法打开下载目录");
        })
      )
    );
  new Setting(root)
    .setName("自动下载总开关")
    .setDesc("只在 Obsidian 打开时新增任务；关闭后现有下载和做种继续。")
    .addToggle(toggle =>
      toggle.setValue(plugin.settings.autoDownloads !== false).onChange(async value => {
        plugin.settings.autoDownloads = value;
        await plugin.save();
        plugin.downloads?.schedule();
        if (value) plugin.downloads?.start();
      })
    );
  new Setting(more)
    .setName("智能发布检查")
    .setDesc("学习发布组的实际发种时间，在预计发布前后更频繁地检查 RSS；样本不足时用常规周期。")
    .addToggle(toggle =>
      toggle.setValue(plugin.settings.smartDownloads !== false).onChange(async value => {
        plugin.settings.smartDownloads = value;
        await plugin.save();
        plugin.downloads?.schedule();
        plugin.notifyQbitSettings();
      })
    );
  new Setting(more)
    .setName("常规检查周期")
    .setDesc("平时检查新资源和完整比对的间隔。")
    .addDropdown(drop =>
      drop
        .addOptions({ 5: "5 分钟", 15: "15 分钟", 30: "30 分钟", 60: "60 分钟" })
        .setValue(String(plugin.settings.downloadIntervalMinutes || 30))
        .onChange(async value => {
          plugin.settings.downloadIntervalMinutes = +value;
          await plugin.save();
          plugin.downloads?.schedule();
        })
    );
  const action = new Setting(root).setName("资源管理");
  const buttons = [];
  action.addButton(button => {
    button
      .setButtonText("打开下载管理")
      .onClick(() => plugin.openDownloadManager().catch(() => plugin.notify("无法打开下载管理，请重试", true)));
  });
  action.addButton(button => {
    buttons.push(button);
    button.setButtonText("刷新并比对").onClick(() => plugin.run(() => plugin.downloads.request()));
  });
  new Setting(more)
    .setName("RSS 与种子文件网络")
    .setDesc("直连超时时改用本机系统代理抓取 RSS 和种子文件，BT 流量不变。")
    .addButton(button => {
      buttons.push(button);
      button.setButtonText("使用系统代理").onClick(() => plugin.run(() => plugin.rssDownloads.useSystemProxy()));
    });
  const update = () => {
    const service = plugin.downloads;
    for (const button of buttons) button.setDisabled(!!service?.running);
    const lines = [];
    if (service?.running) lines.push(service.progress || "正在比对…");
    if (service?.data)
      lines.push(
        `${Object.keys(service.data.works).length} 部作品 · ${Object.keys(service.data.resources).length} 个资源`
      );
    if (service?.lastRun)
      lines.push(
        `上次比对 ${new Date(service.lastRun).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}`
      );
    if (service?.smartPlan && plugin.settings.autoDownloads !== false) {
      const plan = service.smartPlan;
      lines.push(
        plugin.settings.smartDownloads === false
          ? "智能检查已关闭，使用常规周期"
          : `${{ learning: "学习中，使用常规周期", normal: "已学习发布时间，当前使用常规周期", watch: "临近预计发布，加快检查", late: "等待延迟发布" }[plan.mode]} · RSS每${plan.intervalMs / 60000}分钟检查 · ${new Set(plan.models.map(m => m.workId)).size}部作品有预测`
      );
      const next = service.sourceNextAt?.();
      if (Number.isFinite(next))
        lines.push(
          `下次RSS检查 ${new Date(next).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}`
        );
    }
    if (service?.error) lines.push(service.error);
    if (service?.warning) lines.push(service.warning);
    action.setDesc(lines.join("\n"));
  };
  plugin.qbitSettingsViews.add({ el: root, update });
  update();
}

module.exports = { renderSettings, renderRss, renderUpgrade };
