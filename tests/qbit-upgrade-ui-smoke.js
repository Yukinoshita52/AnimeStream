async function runQbitUpgradeUiSmoke(plugin, doc) {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms || 0));
  const results = [], root = doc.createElement("div");
  root.style.cssText = "position:fixed;left:-10000px;top:0;width:900px"; doc.body.append(root);
  let kind = "unknown", preflight = { ok: false, blocks: ["有 1 个任务正在下载、校验或移动"], notes: [] };
  const calls = [];
  const up = {
    busy: "", error: "", state: { current: "5.2.4.10", latest: { version: "5.3.0.10", publishedAt: "2026-11-01T00:00:00Z", url: "https://github.com/x" }, checkedAt: "2026-11-07T01:12:00Z" },
    status: () => ({ kind }), check: async () => calls.push("check"), download: async () => calls.push("download"), skip: async () => calls.push("skip"),
    upgrade: async () => calls.push("upgrade"), preflight: async () => preflight
  };
  const host = { qbitUpgrade: up, settings: {}, save: async () => {}, run: fn => fn(), Modal: plugin.Modal, app: plugin.app, qbitSettingsViews: new Set() };
  plugin.renderQbitUpgrade(root, host);
  const row = [...root.querySelectorAll(".setting-item")].find(r => r.textContent.includes("qBittorrent 版本"));
  const update = () => { for (const v of host.qbitSettingsViews) v.update(); };
  const buttons = () => [...row.querySelectorAll("button")].filter(b => !b.hidden).map(b => b.textContent);
  const pill = () => row.querySelector(".ml-upgrade-pill");
  try {
    assert(row && buttons().join() === "检查更新" && pill().hidden, "未检查时应只有“检查更新”");
    kind = "latest"; update();
    assert(pill().textContent === "已是最新" && row.textContent.includes("当前 5.2.4.10") && buttons().join() === "检查更新", "已是最新状态不对");
    kind = "waiting"; update();
    assert(pill().textContent === "新版本" && buttons().join() === "跳过此版本,查看更新说明" && row.textContent.includes("满 3 天"), "未满 3 天状态不对");
    kind = "download"; update();
    assert(buttons().join() === "跳过此版本,下载并校验" && row.querySelector("button.mod-cta")?.textContent === "下载并校验", "可下载状态不对");
    row.querySelector("button.mod-cta").click(); await tick();
    assert(calls.at(-1) === "download", "点“下载并校验”未调用下载");
    kind = "unsupported"; update();
    assert(buttons().join() === "打开发行页" && row.textContent.includes("只支持 Windows"), "非 Windows 状态不对");
    results.push("版本行按未检查、已是最新、未满 3 天、可下载、不支持各状态显示说明与按钮");

    kind = "ready"; update();
    assert(pill().textContent === "待升级" && buttons().join() === "跳过此版本,升级…", "可升级状态不对");
    row.querySelector("button.mod-cta").click(); await tick(60);
    const modal = doc.querySelector(".ml-upgrade-modal");
    assert(modal && modal.textContent.includes("有 1 个任务正在下载") && modal.querySelectorAll("li").length === 4, "确认弹窗未列出检查结果与步骤");
    const start = [...modal.querySelectorAll("button")].find(b => b.textContent === "开始升级");
    assert(start.disabled, "有阻止项时“开始升级”应不可点");
    [...modal.querySelectorAll("button")].find(b => b.textContent === "取消").click(); await tick(30);
    assert(!doc.querySelector(".ml-upgrade-modal") && !calls.includes("upgrade"), "取消后不应升级");
    preflight = { ok: true, blocks: [], notes: ["当前上传 320 KB/s，升级期间做种会暂停约 1 分钟"] };
    row.querySelector("button.mod-cta").click(); await tick(60);
    const modal2 = doc.querySelector(".ml-upgrade-modal");
    const start2 = [...modal2.querySelectorAll("button")].find(b => b.textContent === "开始升级");
    assert(!start2.disabled && modal2.textContent.includes("320 KB/s"), "检查通过时应可开始，并显示上传提示");
    start2.click(); await tick(30);
    assert(calls.at(-1) === "upgrade" && !doc.querySelector(".ml-upgrade-modal"), "开始升级未调用或弹窗未关闭");
    results.push("确认弹窗列出检查结果与步骤，有阻止项时不能开始，取消不升级，通过后开始升级");
    return { passed: results.length, results };
  } finally {
    doc.querySelectorAll(".modal-container").forEach(m => { if (m.querySelector(".ml-upgrade-modal")) m.remove(); });
    root.remove();
  }
}
