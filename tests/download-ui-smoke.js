async function runDownloadUiSmoke(plugin, doc) {
  const fixturePath = (...parts) => { const P = require("node:path"); return P.join(P.sep === "\\" ? "E:\\" : "/", ...parts); };
  const assert = (v, m) => {
      if (!v) throw new Error(m);
    },
    tick = () => new Promise(r => setTimeout(r, 20)),
    root = doc.createElement("section");
  root.style.cssText = "position:fixed;left:-10000px;width:1024px";
  doc.body.append(root);
  const model = plugin.downloadModel,
    hash = "f".repeat(40),
    r = model.resource({
      title: "[组] 示例 - 01 [1080P]",
      downloadUrl: `https://mikanani.me/Download/${hash}.torrent`,
      workId: "1",
      workName: "示例"
    }),
    data = { version: 1, works: {}, resources: {}, ledger: {} };
  model.merge(data, [r], fixturePath("workspace", "media-library", "AnimeStream", "Downloads"));
  for (let i = 0; i < 17; i++) {
    const id = i.toString(16).padStart(40, "0");
    data.resources[id] = {
      ...r,
      id,
      title: `资源 ${i}`,
      episode: String(i + 2),
      downloadUrl: `https://mikanani.me/Download/${id}.torrent`
    };
  }
  // 旧作品（升级前已有）没有目录状态，按自定义目录处理；新命名流程见 download-naming-ui-smoke。
  for (const w of Object.values(data.works)) { w.rules.folderSource = "custom"; delete w.rules.folderIssue; }
  const calls = [],
    engine = {
      data,
      rows: [],
      listeners: new Set(),
      request: async v => calls.push(v),
      saveRules: async (id, name, rules) => calls.push({ id, name, rules })
    };
  const host = { plugin: { downloads: engine, run: fn => fn() }, downloadEl: root };
  const panel = new plugin.downloadUi.DownloadPanel(host);
  try {
    panel.render();
    assert(root.textContent.includes("下载管理") && root.textContent.includes("集数与版本"), "资源管理布局未呈现");
    assert(root.querySelectorAll("tbody tr").length === 15, "资源列表没有分页");
    [...root.querySelectorAll("button")].find(b => b.textContent === "下一页").click();
    assert(root.querySelectorAll("tbody tr").length === 3, "翻页失败");
    [...root.querySelectorAll("button")].find(b => b.textContent === "设置").click();
    assert(root.textContent.includes("忽略此资源") && root.textContent.includes("名称 / 文件名"), "缺少单条自定义");
    const name = [...root.querySelectorAll("label")]
      .find(l => l.textContent === "名称 / 文件名")
      .querySelector("input");
    name.value = "自定义";
    name.dispatchEvent(new doc.defaultView.Event("input"));
    [...root.querySelectorAll("button")].find(b => b.textContent === "应用").click();
    assert(root.textContent.includes("自定义"), "单条覆盖没有保留");
    [...root.querySelectorAll("button")].find(b => b.textContent === "检查下载状态").click();
    await tick();
    assert(calls[0]?.preview === true && calls[0]?.override, "预览没有传入草稿或意外执行下载");
    [...root.querySelectorAll("button")].find(b => b.textContent === "开始自动下载").click();
    await tick();
    assert(
      calls.some(c => c.id === "1"),
      "保存没有关联规则服务"
    );
    panel.dispose();
    assert(engine.listeners.size === 0, "关闭看板未释放订阅");
    return { passed: 5, realDownloadWrites: 0 };
  } finally {
    panel.dispose();
    root.remove();
  }
}
