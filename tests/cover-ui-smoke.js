async function runCoverUiSmoke(plugin, doc) {
  const results = [], root = doc.createElement("div"), settings = doc.createElement("div");
  doc.body.append(root, settings);
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const source = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1sAAAAASUVORK5CYII=";
  let resolvers = [], calls = 0, saves = 0, clears = 0, invalidations = 0, coverInfo;
  const fake = {
    core: plugin.core, panels: new Set(), busy: false, settings: { coverCache: true },
    notes: async () => [{ file: { path: "memory.md" }, fm: { bgm_id: 1, title: "缓存测试", status: "在看", cover: "https://lain.bgm.tv/pic/cover/l/a.jpg" } }],
    coverSource: (url, info) => { calls++; coverInfo = info; return new Promise(r => { resolvers.push(r); }); },
    covers: { invalidate: () => invalidations++, summary: async () => ({ count: 2, bytes: 1024 }), clear: async () => { clears++; return 2; } },
    save: async () => { saves++; },
    manifest: { id: "media-library" }
  };
  const resolve = value => resolvers.splice(0).forEach(r => r(value));
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  try {
    await panel.mount(); await tick();
    assert(calls === 2 && root.querySelectorAll(".ml-watch-card .ml-cover, .ml-subject-row .ml-cover").length === 2 && !root.querySelector(".ml-cover img"), "等待缓存时不应请求远程图片");
    assert(coverInfo?.bgm_id === 1 && coverInfo.title === "缓存测试", "封面缓存未收到可识别的作品名和 ID");
    resolve(source); await tick();
    assert(root.querySelector(".ml-cover img")?.getAttribute("src") === source, "列表未使用解析后的本地图片");
    results.push("列表通过缓存解析封面，不提前加载远程图");
    // 已解析的地址会在面板内复用；下面两步模拟尚未解析过的封面。
    panel.coverSources.clear();
    panel.renderDetail(fake.notes ? (await fake.notes())[0] : null); await tick(); resolve(null); await tick();
    assert(root.querySelector(".ml-cover-fallback") && !root.querySelector(".ml-cover.is-loading") && !root.querySelector(".ml-cover img"), "网络失败未显示占位");
    results.push("详情下载失败保留占位，不阻塞进度页");
    panel.coverSources.clear();
    panel.showList(); await tick();
    const old = root.querySelector(".ml-cover");
    panel.showList(); resolve(source); await tick();
    assert(!old.querySelector("img"), "迟到图片修改了旧列表");
    resolve(source); panel.dispose(); await tick();
    assert(!root.querySelector(".ml-cover img"), "卸载后仍渲染封面");
    results.push("切页与卸载忽略迟到图片");
    fake.panels.clear();
    plugin.renderCoverSettings(settings, fake); await tick();
    assert(settings.textContent.includes("2 张"), "缓存统计未显示");
    const toggle = settings.querySelector('[role="switch"]') || settings.querySelector("input[type=checkbox]") || settings.querySelector(".checkbox-container");
    toggle.click(); await tick();
    assert(fake.settings.coverCache === false && saves === 1 && invalidations === 1, "缓存开关未保存或未取消排队");
    const clear = [...settings.querySelectorAll("button")].find(b => b.textContent === "清空封面缓存");
    clear.click(); await tick();
    assert(clears === 1 && !clear.disabled, "缓存清空按钮未恢复");
    results.push("设置开关、统计与清空");
    return { passed: results.length, results };
  } finally { panel.dispose(); root.remove(); settings.remove(); }
}
