async function runDebugUiSmoke(plugin, doc) {
  const root = doc.createElement("div"); doc.body.appendChild(root);
  const cases = [], assert = (value, message) => { if (!value) throw new Error(message); };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  let saves = 0, clears = 0, tests = 0, files = 2;
  const fake = {
    settings: { debugLogging: true, bangumiTimeoutSeconds: 30 },
    logger: { folder: "memory-logs", record() {}, summary: async () => ({ count: files, bytes: files * 1024, error: "" }),
      clear: async () => { clears++; const removed = files; files = 0; return removed; } },
    save: async () => { saves++; }, run: async action => action(),
    testBangumiConnection: async () => { tests++; }, openDebugFolder: async () => {}
  };
  try {
    plugin.renderDebugSettings(root, fake); await tick();
    assert(root.textContent.includes("启用本地调试日志") && root.textContent.includes("2 个文件"), "日志开关或现有文件统计未显示");
    cases.push("显示开关与现有日志统计");
    const toggle = root.querySelector('[role="switch"]') || root.querySelector("input[type=checkbox]") || root.querySelector(".checkbox-container");
    assert(toggle, "没有日志开关"); toggle.click(); await tick();
    assert(fake.settings.debugLogging === false && saves === 1 && files === 2, "关闭没有持久化或错误删除了日志");
    cases.push("关闭持久化且保留现有日志");
    toggle.click(); await tick(); assert(fake.settings.debugLogging === true && saves === 2, "重新启用没有保存");
    cases.push("重新启用日志");
    const select = root.querySelector("select"); select.value = "60"; select.dispatchEvent(new Event("change")); await tick();
    assert(fake.settings.bangumiTimeoutSeconds === 60 && saves === 3, "超时设置没有持久化");
    cases.push("超时设置持久化");
    [...root.querySelectorAll("button")].find(button => button.textContent === "测试 Bangumi 连接").click(); await tick();
    assert(tests === 1 && clears === 0, "连接诊断触发了错误操作");
    cases.push("连接诊断独立于全部收藏刷新");
    [...root.querySelectorAll("button")].find(button => button.textContent === "清空已有日志").click(); await tick();
    assert(clears === 1 && files === 0 && root.textContent.includes("0 个文件"), "日志没有清空或文件统计没有更新");
    cases.push("主动清空并更新统计");
    return { passed: cases.length, cases, realNetworkWrites: 0, realLogDeletes: 0 };
  } finally { root.remove(); }
}
