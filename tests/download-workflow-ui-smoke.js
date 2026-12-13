async function runDownloadWorkflowUiSmoke(plugin, doc) {
  const fixturePath = (...parts) => { const P = require("node:path"); return P.join(P.sep === "\\" ? "E:\\" : "/", ...parts); };
  const assert = (v, m) => {
      if (!v) throw new Error(m);
    },
    clone = x => JSON.parse(JSON.stringify(x)),
    tick = () => new Promise(r => setTimeout(r, 10)),
    M = plugin.downloadModel;
  const root = doc.createElement("section"),
    data = { version: 1, works: {}, resources: {}, ledger: {} };
  root.style.cssText = "position:fixed;left:-12000px;width:1000px";
  doc.body.append(root);
  const hash = "a".repeat(40),
    resource = M.resource({
      title: "[ANi] 作品 - 04 [1080P]",
      downloadUrl: `https://mikanani.me/Download/${hash}.torrent`,
      workId: "1",
      workName: "作品一"
    });
  M.merge(data, [resource], fixturePath("workspace", "media-library", "AnimeStream", "Downloads"));
  // 旧作品（升级前已有）没有目录状态，按自定义目录处理；新命名流程见 download-naming-ui-smoke。
  for (const w of Object.values(data.works)) { w.rules.folderSource = "custom"; delete w.rules.folderIssue; }
  const saves = [],
    checks = [],
    results = [],
    engine = {
      data,
      rows: [],
      listeners: new Set(),
      request: async options => checks.push(options),
      saveRules: async (id, name, rules, options) => {
        saves.push({ id, name, rules: clone(rules), options });
        Object.assign(data.works[id], { name, rules: clone(rules) });
        for (const fn of engine.listeners) fn();
      }
    };
  let settingsOpened = 0;
  const host = { downloads: engine, settings: { autoDownloads: true }, openDownloadSettings: () => settingsOpened++ },
    panel = new plugin.downloadUi.DownloadPanel({ plugin: host, downloadEl: root });
  const click = text => {
    const b = [...root.querySelectorAll("button")].find(b => b.textContent === text);
    assert(b && !b.disabled, `按钮不可用：${text}`);
    b.click();
  };
  const folder = () =>
    [...root.querySelectorAll("label")]
      .find(l => l.querySelector("span")?.textContent === "下载目录")
      .querySelector("input");
  const type = value => {
    const i = folder();
    i.value = value;
    i.dispatchEvent(new doc.defaultView.Event("input"));
  };
  try {
    panel.render();
    assert(
      panel.saveButton.textContent === "开始自动下载" &&
        !root.textContent.includes("自动补齐") &&
        !root.textContent.includes("预览补齐计划"),
      "旧入口仍存在"
    );
    assert(
      root.querySelectorAll(".ml-download-footer button").length === 1 &&
        panel.previewButton.closest(".ml-download-menu"),
      "检查仍占主操作位置"
    );
    assert(root.querySelector("tbody input").checked, "尚未启用时勾选范围与实际开始下载不一致");
    results.push("单一开始入口，检查移入更多，预选范围明确");
    click("开始自动下载");
    await panel.saving.get("1");
    assert(saves.length === 1 && saves[0].rules.enabled && data.works["1"].rules.enabled, "开始动作未保存并开启");
    assert(
      panel.saveButton.textContent === "保存更改" &&
        panel.saveButton.disabled &&
        root.textContent.includes("已开启自动下载"),
      "开启后没有进入已保存状态"
    );
    results.push("开始保存并启用，无修改时不重复提交");
    const savedFolder = data.works["1"].rules.folder;
    type(savedFolder + "-新目录");
    assert(!panel.saveButton.disabled && root.textContent.includes("有未保存的更改"), "修改未激活保存");
    click("保存更改");
    await panel.saving.get("1");
    assert(data.works["1"].rules.folder.endsWith("-新目录") && panel.saveButton.disabled, "修改未保存");
    results.push("修改明确提示，保存更改立即落地");
    const persisted = data.works["1"].rules.folder;
    type(persisted + "-未提交");
    click("关闭自动下载");
    await panel.saving.get("1");
    assert(
      !data.works["1"].rules.enabled && data.works["1"].rules.folder === persisted,
      "关闭时提交了未保存的其他字段"
    );
    assert(panel.draft(data.works["1"]).rules.folder.endsWith("-未提交"), "关闭丢弃草稿");
    results.push("关闭只影响未来下载，保留其他草稿");
    click("仅保存设置（不开启）");
    await panel.saving.get("1");
    assert(
      !saves.at(-1).rules.enabled && saves.at(-1).options.download === false && !data.works["1"].rules.enabled,
      "仅保存错误开启下载"
    );
    results.push("仅保存设置保持关闭且不启动后台下载");
    click("检查下载状态");
    await tick();
    click("刷新资源");
    await tick();
    assert(
      checks.length === 2 &&
        checks.every(x => x.preview && x.workId === "1") &&
        checks[0].discover === false &&
        checks[1].discover === true,
      "检查与刷新未限定当前作品或错误开始下载"
    );
    results.push("检查只读，刷新只更新当前作品");
    host.settings.autoDownloads = false;
    panel.refresh();
    assert(panel.saveButton.textContent === "打开自动下载设置", "全局暂停仍宣称可以直接开始");
    const n = saves.length;
    click("打开自动下载设置");
    await tick();
    assert(settingsOpened === 1 && saves.length === n && !data.works["1"].rules.enabled, "擅自恢复全局下载");
    host.settings.autoDownloads = true;
    const work = data.works["1"],
      draft = panel.draft(work);
    engine.rows = [
      {
        resource,
        status: "complete",
        inspected: true,
        work: { ...work, rules: clone(draft.rules) },
        task: { progress: 1, state: "stalledUP", ratio: 0.4 }
      }
    ];
    panel.refresh();
    assert(
      root.textContent.includes("做种中") && root.textContent.includes("分享率 0.40"),
      "完成任务未显示真实做种状态"
    );
    engine.rows[0].task.state = "stoppedUP";
    panel.refresh();
    assert(root.textContent.includes("已下载 · 已停止"), "手动停止被显示成做种中");
    results.push("全局暂停不暗自恢复，做种与手动停止明确区分");
    return { passed: results.length, results, realFileWrites: 0, realDownloadWrites: 0 };
  } finally {
    panel.dispose();
    root.remove();
  }
}
