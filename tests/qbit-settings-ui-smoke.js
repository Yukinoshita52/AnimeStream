async function runQbitSettingsUiSmoke(plugin, doc) {
  const fixturePath = (...parts) => { const P = require("node:path"); return P.join(P.sep === "\\" ? "E:\\" : "/", ...parts); };
  const assert = (ok, message) => {
      if (!ok) throw new Error(message);
    },
    tick = () => new Promise(r => setTimeout(r, 10)),
    results = [];
  const root = doc.createElement("div");
  root.className = "media-library-settings";
  root.style.cssText = "position:fixed;left:-10000px;width:736px";
  doc.body.append(root);
  let saves = 0,
    tests = 0;
  const host = {
    app: plugin.app,
    settings: {
      qbitUrl: "http://127.0.0.1:8070",
      qbitAuthMode: "password",
      qbitUsername: "user",
      qbitSecret: "",
      qbitApiKeySecret: "",
      qbitTimeoutSeconds: 10,
      downloadRoot: fixturePath("workspace", "media-library", "AnimeStream")
    },
    state: { qbitCheck: null },
    save: async () => {
      saves++;
    },
    run: fn => fn(),
    testQbitConnection: async () => {
      tests++;
    },
    qbitSettingsIdentity() {
      return JSON.stringify(this.settings);
    },
    notifyQbitSettings() {
      for (const v of this.qbitSettingsViews || [])
        if (v.el.isConnected) v.update();
        else this.qbitSettingsViews.delete(v);
    }
  };
  try {
    plugin.renderQbitSettings(root, host);
    assert(
      root.textContent.includes("Web UI 地址") && root.textContent.includes(host.settings.downloadRoot),
      "连接或目标目录未展示"
    );
    assert(
      root.textContent.includes("Web UI 用户名") && root.textContent.includes("Web UI 密码"),
      "旧密码模式没有恢复"
    );
    const mode = root.querySelector("select");
    mode.value = "api-key";
    mode.dispatchEvent(new doc.defaultView.Event("change"));
    await tick();
    assert(host.settings.qbitAuthMode === "api-key" && root.textContent.includes("API 密钥"), "API密钥模式切换失败");
    assert(
      !root.textContent.includes("Web UI 用户名") && !root.textContent.includes("Web UI 密码"),
      "密钥模式仍要求账户密码"
    );
    results.push("设置恢复连接配置、目标目录，密码与API密钥使用钥匙串并可切换");
    const test = [...root.querySelectorAll("button")].find(b => b.textContent === "测试连接");
    test.click();
    await tick();
    assert(tests === 1, "连接按钮没有调用探测");
    host.qbitConnecting = true;
    host.notifyQbitSettings();
    assert(test.disabled && test.textContent === "测试中…", "探测期间没有阻止重复点击");
    host.qbitConnecting = false;
    host.state.qbitCheck = {
      version: "v5.2.3.10",
      apiVersion: "2.14.1",
      torrentCount: 2,
      feedCount: 0,
      ruleCount: 0,
      checkedAt: "2026-10-25T15:00:00Z",
      settings: host.qbitSettingsIdentity()
    };
    host.notifyQbitSettings();
    assert(root.textContent.includes("已连接 v5.2.3.10") && root.textContent.includes("2 个任务"), "缺少真实连接摘要");
    host.qbitConnectionError = "认证失败";
    host.notifyQbitSettings();
    assert(
      root.textContent.includes("上次成功") && !root.textContent.includes("已连接 v5.2.3.10"),
      "失败后仍把旧结果标为当前连接成功"
    );
    results.push("探测按钮防重、摘要与验证时间、失败时旧结果不冒充当前成功");
    const address = root.querySelector("input");
    address.value = "http://localhost:9000";
    address.dispatchEvent(new doc.defaultView.Event("input"));
    await tick();
    assert(
      host.settings.qbitUrl === address.value && host.state.qbitCheck === null && saves >= 2,
      "修改连接没有清除旧验证或保存配置"
    );
    let rescheduled = 0;
    host.downloads = {
      smartPlan: { mode: "watch", intervalMs: 60000, models: [{ workId: "1" }] },
      sourceNextAt: () => Date.now() + 60000,
      schedule: () => rescheduled++
    };
    host.notifyQbitSettings();
    assert(
      root.textContent.includes("临近预计发布，加快检查") && root.textContent.includes("下次RSS检查"),
      "智能检查状态未显示"
    );
    const smart = [...root.querySelectorAll(".setting-item")].find(
      row => row.querySelector(".setting-item-name")?.textContent === "智能发布检查"
    );
    const toggle = smart?.querySelector(".checkbox-container");
    assert(toggle?.classList.contains("is-enabled"), "智能检查未默认开启");
    toggle.click();
    await tick();
    assert(
      host.settings.smartDownloads === false && rescheduled === 1 && root.textContent.includes("智能检查已关闭"),
      "关闭智能检查没有保存或重新调度"
    );
    const interval = [...root.querySelectorAll(".setting-item")]
      .find(row => row.querySelector(".setting-item-name")?.textContent === "常规检查周期")
      ?.querySelector("select");
    assert(interval?.value === "30", "原有常规周期未保留");
    results.push("智能检查默认开启，显示下一次RSS检查并可关闭，常规周期继续保留");
    root.remove();
    host.notifyQbitSettings();
    assert(host.qbitSettingsViews.size === 0, "关闭设置后引用未释放");
    results.push("连接配置变更清除旧验证，关闭设置释放状态引用");
    return { passed: results.length, results, realNetworkWrites: 0, realFileWrites: 0 };
  } finally {
    root.remove();
  }
}
