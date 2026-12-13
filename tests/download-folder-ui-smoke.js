async function runDownloadFolderUiSmoke(plugin, doc) {
  const fixturePath = (...parts) => { const P = require("node:path"); return P.join(P.sep === "\\" ? "E:\\" : "/", ...parts); };
  const assert = (value, message) => {
      if (!value) throw new Error(message);
    },
    tick = () => new Promise(resolve => setTimeout(resolve, 10)),
    M = plugin.downloadModel,
    data = { version: 1, works: {}, resources: {}, ledger: {} },
    root = doc.createElement("section");
  root.style.cssText = "position:fixed;left:-12000px;width:1000px";
  doc.body.append(root);
  for (let id = 1; id <= 2; id++)
    M.merge(
      data,
      [
        M.resource({
          title: `[Group] 番剧${id} - 01 [1080P]`,
          downloadUrl: `https://mikanani.me/Download/${id.toString(16).padStart(40, "0")}.torrent`,
          workId: String(id),
          workName: `番剧${id}`
        })
      ],
      fixturePath("workspace", "media-library", "AnimeStream", "Downloads")
    );
  // 旧作品（升级前已有）没有目录状态，按自定义目录处理；新命名流程见 download-naming-ui-smoke。
  for (const w of Object.values(data.works)) { w.rules.folderSource = "custom"; delete w.rules.folderIssue; }
  const calls = [],
    notices = [],
    engine = {
      data,
      rows: [],
      listeners: new Set(),
      running: Promise.resolve(),
      request: async () => {
        throw new Error("不应触发比对");
      },
      saveRules: async () => {
        throw new Error("不应触发保存");
      }
    },
    host = {
      downloads: engine,
      busy: true,
      run: () => {
        throw new Error("不应使用全局操作锁");
      },
      openDownloadFolder: async folder => calls.push(folder || "root"),
      notify: (message, error) => notices.push({ message, error })
    };
  const panel = new plugin.downloadUi.DownloadPanel({ plugin: host, downloadEl: root }),
    click = text => {
      const b = [...root.querySelectorAll("button")].find(b => b.textContent === text);
      assert(b && !b.disabled, "文件夹入口不可用");
      b.click();
    };
  try {
    panel.render();
    click("打开下载总目录");
    await tick();
    assert(calls[0] === "root", "总目录入口没有调用默认目录");
    const input = [...root.querySelectorAll("label")]
      .find(l => l.querySelector("span")?.textContent === "下载目录")
      .querySelector("input");
    input.value = fixturePath("作品 自定义", "[Group] 番剧1");
    input.dispatchEvent(new doc.defaultView.Event("input"));
    click("打开文件夹");
    await tick();
    assert(calls[1] === input.value, "没有使用当前作品正在编辑的目录");
    assert(data.works["1"].rules.folder !== input.value, "打开目录时擅自保存草稿");
    const work = [...root.querySelectorAll(".ml-download-works button")].find(b => b.textContent.startsWith("番剧2"));
    work.click();
    click("打开文件夹");
    await tick();
    assert(calls[2] === data.works["2"].rules.folder, "切换作品后仍打开上一部的目录");
    host.openDownloadFolder = async () => {
      throw new Error("private-native-details");
    };
    click("打开文件夹");
    await tick();
    assert(notices.some(n => n.error) && !JSON.stringify(notices).includes("private-native"), "文件夹打开失败未脱敏");
    return {
      passed: 3,
      results: [
        "总目录与当前草稿目录分别打开",
        "后台运行时可用，切换作品正确且不保存或下载",
        "系统打开失败采用临时脱敏通知"
      ],
      realFileWrites: 0,
      realDownloadWrites: 0
    };
  } finally {
    panel.dispose();
    root.remove();
  }
}
