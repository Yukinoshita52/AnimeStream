async function runDownloadLayoutUiSmoke(plugin, doc) {
  const fixturePath = (...parts) => { const P = require("node:path"); return P.join(P.sep === "\\" ? "E:\\" : "/", ...parts); };
  const assert = (value, message) => {
      if (!value) throw new Error(message);
    },
    model = plugin.downloadModel,
    data = { version: 1, works: {}, resources: {}, ledger: {} },
    rootPath = fixturePath("workspace", "media-library", "AnimeStream", "Downloads");
  for (let i = 0; i < 18; i++) {
    const hash = i.toString(16).padStart(40, "0");
    model.merge(
      data,
      [
        model.resource({
          title: `[字幕组] 带有较长名称的作品 - ${String(i + 1).padStart(2, "0")} [1080P][简繁内封]`,
          downloadUrl: `https://mikanani.me/Download/${hash}.torrent`,
          workId: "1",
          workName: "测试作品"
        })
      ],
      rootPath
    );
  }
  // 旧作品（升级前已有）没有目录状态，按自定义目录处理；新命名流程见 download-naming-ui-smoke。
  for (const w of Object.values(data.works)) { w.rules.folderSource = "custom"; delete w.rules.folderIssue; }
  const engine = { data, rows: [], listeners: new Set(), request: async () => {}, saveRules: async () => {} },
    host = doc.createElement("div");
  host.className = "ml-library-view ml-bangumi";
  doc.body.append(host);
  const root = doc.createElement("section");
  root.className = "ml-download-region";
  host.append(root);
  const panel = new plugin.downloadUi.DownloadPanel({
      plugin: { downloads: engine, run: fn => fn() },
      downloadEl: root
    }),
    results = [];
  const frame = () =>
    new Promise(resolve => doc.defaultView.requestAnimationFrame(() => doc.defaultView.requestAnimationFrame(resolve)));
  try {
    for (const [width, height] of [
      [960, 420],
      [360, 480]
    ]) {
      host.style.cssText = `position:fixed;left:-12000px;top:0;width:${width}px;height:${height}px;`;
      panel.render();
      await frame();
      const footer = root.querySelector(".ml-download-footer"),
        scroll = root.querySelector(".ml-download-body"),
        save = panel.saveButton;
      const bounds = root.getBoundingClientRect(),
        visible = button => {
          const r = button.getBoundingClientRect();
          return r.height > 0 && r.top >= bounds.top - 1 && r.bottom <= bounds.bottom + 1;
        };
      assert(footer.parentElement === root, "操作栏仍在会被裁剪的资源区域内");
      assert(visible(save), `${width}px宽度下操作按钮不完整可见`);
      assert(scroll.scrollHeight > scroll.clientHeight && scroll.clientHeight > 0, "资源内容未进入独立滚动区域");
      scroll.scrollTop = scroll.scrollHeight;
      await frame();
      assert(scroll.scrollTop > 0 && visible(save), "滚动后按钮消失或内容无法到达");
      const offset = scroll.scrollTop;
      for (const fn of engine.listeners) fn();
      await frame();
      assert(root.querySelector(".ml-download-body").scrollTop === offset, "后台更新导致资源列表回到顶部");
      root.hidden = true;
      assert(doc.defaultView.getComputedStyle(root).display === "none", "切换其他页面后下载区域未隐藏");
      root.hidden = false;
      results.push(`${width}×${height}操作栏可见，资源可滚动且隐藏切换正常`);
    }
    return { passed: results.length, results, realFileWrites: 0, realDownloadWrites: 0 };
  } finally {
    panel.dispose();
    host.remove();
  }
}
