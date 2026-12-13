async function runDownloadInteractionUiSmoke(plugin, doc) {
  const fixturePath = (...parts) => { const P = require("node:path"); return P.join(P.sep === "\\" ? "E:\\" : "/", ...parts); };
  const assert = (value, message) => {
      if (!value) throw new Error(message);
    },
    clone = value => JSON.parse(JSON.stringify(value)),
    tick = () => new Promise(r => setTimeout(r, 20));
  const deferred = () => {
      let resolve;
      const promise = new Promise(r => (resolve = r));
      return { promise, resolve };
    },
    M = plugin.downloadModel;
  const data = { version: 1, works: {}, resources: {}, ledger: {} },
    root = doc.createElement("section"),
    results = [];
  root.style.cssText = "position:fixed;left:-12000px;top:0;width:1000px;";
  doc.body.append(root);
  const add = (id, workId, group, episode, quality = "1080P", language = "CHS") =>
    M.merge(
      data,
      [
        M.resource({
          title: `[${group}] 番剧${workId} - ${String(episode).padStart(2, "0")} [${quality}][${language}]`,
          downloadUrl: `https://mikanani.me/Download/${id.toString(16).padStart(40, "0")}.torrent`,
          workId,
          workName: `番剧${workId}`
        })
      ],
      fixturePath("workspace", "media-library", "AnimeStream", "Downloads")
    );
  for (let i = 1; i <= 18; i++) add(i, "1", "ANi", i);
  add(19, "1", "Other", 19, "720P");
  add(20, "1", "Other", 20, "1080P", "CHT");
  add(21, "2", "ANi", 1);
  // 旧作品（升级前已有）没有目录状态，按自定义目录处理；新命名流程见 download-naming-ui-smoke。
  for (const w of Object.values(data.works)) { w.rules.folderSource = "custom"; delete w.rules.folderIssue; }
  const calls = [],
    notices = [],
    gates = new Map(),
    background = deferred(),
    engine = {
      data,
      rows: [],
      listeners: new Set(),
      request: async () => {},
      saveRules: async (id, name, rules) => {
        const snapshot = clone(rules);
        calls.push({ id, name, rules: snapshot });
        await gates.get(id)?.promise;
        Object.assign(data.works[id], { name, rules: snapshot });
        for (const fn of engine.listeners) fn();
      }
    };
  const panel = new plugin.downloadUi.DownloadPanel({
    plugin: {
      downloads: engine,
      busy: true,
      run: () => {
        throw new Error("不应使用全插件操作锁");
      },
      notify: (message, error) => notices.push({ message, error }),
      logger: { record() {} }
    },
    downloadEl: root
  });
  const field = label =>
    [...root.querySelectorAll("label")]
      .find(l => l.querySelector("span")?.textContent === label)
      ?.querySelector("input,select");
  const change = (input, value) => {
    input.value = value;
    input.dispatchEvent(new doc.defaultView.Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  };
  const click = text => {
    const b = [...root.querySelectorAll("button")].find(b => b.textContent === text);
    assert(b, `找不到按钮：${text}`);
    b.click();
    return b;
  };
  const selectWork = id => {
    const b = [...root.querySelectorAll(".ml-download-works button")].find(b => b.textContent.startsWith(`番剧${id}`));
    assert(b, "找不到作品");
    b.click();
  };
  try {
    panel.render();
    assert(panel.selected === "1", "测试初始作品错误");
    assert(root.querySelectorAll(".ml-download-primary label").length === 2, "常用设置没有压缩为发布组和目录");
    assert(
      !root.querySelector(".ml-download-advanced").open &&
        root.querySelectorAll(".ml-download-advanced label").length === 4,
      "更多设置没有默认折叠"
    );
    results.push("简化常用设置，其余默认折叠");
    change(field("发布组"), "");
    click("下一页");
    assert(panel.page === 2, "未进入第二页");
    change(field("发布组"), "Other");
    assert(panel.page === 1 && root.querySelectorAll("tbody tr").length === 2, "切换发布组未重置分页");
    assert(
      [...root.querySelectorAll("tbody tr")].every(
        tr => tr.querySelector(".ml-download-group").textContent === "Other"
      ),
      "表格仍有不匹配发布组"
    );
    assert(root.querySelector(".ml-download-resource-heading").textContent.includes("匹配 2 / 20"), "匹配数量不正确");
    results.push("发布组即时筛选并重置分页");
    const details = root.querySelector(".ml-download-advanced");
    details.open = true;
    await tick();
    change(field("包含关键词"), "1080p");
    assert(root.querySelectorAll(".ml-download-resource-title").length === 1, "包含关键词未即时筛选");
    change(field("排除关键词"), "CHT");
    assert(root.textContent.includes("没有匹配资源"), "排除关键词未呈现空结果");
    change(field("包含关键词"), "");
    change(field("排除关键词"), "");
    change(field("发布组"), "ANi");
    results.push("关键词即时筛选与空结果");
    const draft = panel.draft(data.works["1"]),
      firstId = (18).toString(16).padStart(40, "0"),
      otherId = (20).toString(16).padStart(40, "0");
    draft.rules.overrides[firstId] = { ignore: true };
    draft.rules.overrides[otherId] = { selected: true };
    panel.renderRows();
    assert(
      root.textContent.includes("已忽略") && root.querySelectorAll(".ml-download-resource-title").length === 15,
      "关闭自动补齐或忽略状态错误隐藏匹配资源"
    );
    assert(!root.querySelector("tbody").textContent.includes("[Other]"), "旧单条勾选绕过发布组筛选");
    assert(calls.length === 0, "调整筛选器时擅自保存");
    results.push("忽略项可恢复，筛选与自动开关独立");
    engine.running = background.promise;
    panel.refresh();
    assert(!panel.saveButton.disabled && panel.previewButton.disabled, "后台比对仍锁住保存按钮");
    results.push("后台网络与全插件忙碌不阻塞本地保存");
    gates.set("1", deferred());
    gates.set("2", deferred());
    click("开始自动下载");
    const first = panel.saving.get("1");
    assert(panel.saveButton.disabled, "同一作品重复保存未防重");
    selectWork("2");
    assert(!panel.saveButton.disabled, "另一作品保存被锁住");
    const folderBefore = field("下载目录").value;
    click("开始自动下载");
    const second = panel.saving.get("2");
    await tick();
    assert(calls.length === 2 && calls[0].id === "1" && calls[1].id === "2", "不同作品未同时提交保存");
    const folder = field("下载目录");
    folder.focus();
    change(folder, folderBefore + "-草稿继续编辑");
    gates.get("1").resolve();
    await first;
    assert(field("下载目录") === folder && doc.activeElement === folder, "另一作品保存导致当前输入框重建或焦点丢失");
    gates.get("2").resolve();
    await second;
    assert(calls[1].rules.folder === folderBefore, "保存快照被后续输入篡改");
    assert(panel.drafts.get("2").rules.folder.endsWith("-草稿继续编辑"), "未保存的新输入被旧保存回调删除");
    assert(
      panel.drafts.get("1") === draft && !panel.saving.has("1") && !panel.saveButton.disabled,
      "完成保存后草稿引用丢失或状态未清理"
    );
    results.push("独立保存及保存中继续编辑，焦点与草稿保留");
    engine.saveRules = async () => {
      throw new Error("raw-private-fixture");
    };
    const failed = panel.saveCurrent(data.works["2"], panel.draft(data.works["2"]));
    assert((await failed) === false, "保存失败未正确报告");
    assert(panel.drafts.has("2") && !panel.saveButton.disabled, "失败后草稿丢失或按钮锁死");
    assert(notices.some(n => n.error) && !JSON.stringify(notices).includes("raw-private"), "错误提示未脱敏");
    results.push("保存失败保留草稿，可继续保存");
    selectWork("1");
    assert(root.querySelector(".ml-download-advanced").open, "切换作品后更多设置展开状态未保留");
    change(field("发布组"), "Other");
    assert(
      [...root.querySelectorAll("tbody tr")].every(
        tr => tr.querySelector(".ml-download-group").textContent === "Other"
      ),
      "保存后筛选器与草稿引用脱节"
    );
    click("设置");
    const editor = panel.editor,
      custom = [...editor.querySelectorAll('input[type="text"]')][1];
    custom.focus();
    change(custom, "未提交的资源名称");
    engine.progress = "正在核对其他作品";
    for (const fn of engine.listeners) fn();
    assert(
      panel.editor === editor &&
        editor.isConnected &&
        custom.value === "未提交的资源名称" &&
        doc.activeElement === custom,
      "后台进度刷新破坏单条编辑器"
    );
    results.push("后台刷新保留单条资源编辑与焦点");
    return { passed: results.length, results, realFileWrites: 0, realDownloadWrites: 0 };
  } finally {
    gates.forEach(g => g.resolve());
    background.resolve();
    panel.dispose();
    root.remove();
  }
}
