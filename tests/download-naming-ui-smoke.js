async function runDownloadNamingUiSmoke(plugin, doc) {
  const P = require("node:path");
  const fixturePath = (...parts) => P.join(P.sep === "\\" ? "E:\\" : "/", ...parts);
  const assert = (v, m) => { if (!v) throw new Error(m); },
    tick = () => new Promise(r => setTimeout(r, 30)),
    results = [],
    M = plugin.downloadModel,
    root = fixturePath("workspace", "media-library", "AnimeStream", "Downloads"),
    clone = v => JSON.parse(JSON.stringify(v));
  const rules = extra => ({ enabled: true, nameTemplate: "", include: "", exclude: "", overrides: {}, folder: P.join(root, "占位"), ...extra });
  const data = {
    version: 1, resources: {}, ledger: {},
    works: {
      1: { id: "1", name: "乱马1/2 第三季", rules: rules({ group: "喵萌奶茶屋&LoliHouse", bangumiId: 501, folderSource: "pending",
        folderIssue: "含有“/”（路径分隔符）", folderCandidate: "[喵萌奶茶屋&LoliHouse] 乱马1/2 第三季" }) },
      2: { id: "2", name: "冰之城墙 第二季", rules: rules({ group: "喵萌奶茶屋&LoliHouse", bangumiId: 502, folderSource: "auto",
        folder: P.join(root, "[喵萌奶茶屋&LoliHouse] 冰之城墙 第二季") }) },
      3: { id: "3", name: "未选发布组", rules: rules({ group: "", bangumiId: 503, folderSource: "pending", folderIssue: "请先选定发布组" }) },
      4: { id: "4", name: "旧作品", rules: rules({ group: "ANi", folder: P.join(root, "旧目录") }) }
    }
  };
  const confirms = [], saves = [],
    engine = {
      data, root, rows: [], listeners: new Set(), titles: new Map([[501, "乱马1/2 第三季"]]),
      request: async () => {},
      saveRules: async (id, name, next) => { saves.push({ id, rules: clone(next) }); },
      confirmFolder: async (id, name) => {
        confirms.push(name);
        const folder = M.namedFolder(data.works[id], name, { root, works: data.works });
        Object.assign(data.works[id].rules, { folder, folderSource: "confirmed" });
        delete data.works[id].rules.folderIssue; delete data.works[id].rules.folderCandidate;
        for (const fn of engine.listeners) fn();
      }
    };
  const host = doc.createElement("section");
  host.style.cssText = "position:fixed;left:-10000px;width:1024px";
  doc.body.append(host);
  const fake = { downloads: engine, run: fn => fn(), Modal: plugin.Modal, app: plugin.app, notify() {}, logger: { record() {} }, settings: {} };
  const panel = new plugin.downloadUi.DownloadPanel({ plugin: fake, downloadEl: host });
  const pick = name => [...host.querySelectorAll(".ml-download-work-list button")].find(b => b.firstChild?.textContent === name || b.textContent.startsWith(name));
  const modal = () => doc.querySelector(".ml-folder-name");
  const type = (input, value) => { input.value = value; input.dispatchEvent(new doc.defaultView.Event("input")); };
  try {
    panel.render();
    pick("乱马1/2 第三季").click();
    assert(pick("乱马1/2 第三季").querySelector("small").textContent === "待命名" && pick("未选发布组").querySelector("small").textContent === "待命名", "左侧列表未标出待命名");
    assert(host.querySelector(".ml-download-work-state").textContent === "待命名，未开始下载", "作品状态未显示待命名");
    const issue = host.querySelector(".ml-download-folder-issue").textContent;
    assert(issue.includes("“[喵萌奶茶屋&LoliHouse] 乱马1/2 第三季”含有“/”") && issue.includes("不能作为单层文件夹"), `待命名原因不准确：${issue}`);
    results.push("待命名作品在列表、状态和下载目录行给出原因");

    [...host.querySelectorAll("button")].find(b => b.textContent === "命名…").click(); await tick();
    assert(modal(), "命名弹窗未打开");
    let input = modal().querySelector("input"), confirm = [...modal().querySelectorAll("button")].find(b => b.textContent === "确认并保存");
    assert(input.value === "[喵萌奶茶屋&LoliHouse] 乱马1/2 第三季" && confirm.disabled, "弹窗未预填原名或允许确认非法名称");
    assert(modal().textContent.includes("乱马1/2 第三季") && modal().textContent.includes("喵萌奶茶屋&LoliHouse"), "弹窗缺少中文名或发布组");
    [...modal().querySelectorAll("button")].find(b => b.textContent === "取消").click(); await tick();
    assert(!modal() && data.works[1].rules.folderSource === "pending" && !confirms.length, "取消后应保持待命名且不保存");
    results.push("弹窗预填原名、非法名称不能确认，取消后保持待命名");

    [...host.querySelectorAll("button")].find(b => b.textContent === "命名…").click(); await tick();
    input = modal().querySelector("input"); confirm = [...modal().querySelectorAll("button")].find(b => b.textContent === "确认并保存");
    type(input, "[喵萌奶茶屋&LoliHouse] 冰之城墙 第二季".toUpperCase().replace("LOLIHOUSE", "lolihouse"));
    assert(confirm.disabled && modal().textContent.includes("重名"), "与其他作品撞名（大小写不同）时仍可确认");
    type(input, "CON");
    assert(confirm.disabled && modal().textContent.includes("保留名称"), "保留名称未拦截");
    type(input, "[喵萌奶茶屋&LoliHouse] 乱马½ 第三季");
    assert(!confirm.disabled && modal().textContent.includes(P.join(root, "[喵萌奶茶屋&LoliHouse] 乱马½ 第三季")), "合法名称不可确认或未显示保存位置");
    confirm.click(); await tick();
    assert(!modal() && confirms.join() === "[喵萌奶茶屋&LoliHouse] 乱马½ 第三季" && data.works[1].rules.folderSource === "confirmed", "确认后未保存或弹窗未关闭");
    assert(host.querySelector(".ml-download-folder-path")?.textContent === P.join(root, "[喵萌奶茶屋&LoliHouse] 乱马½ 第三季") && host.textContent.includes("已确认的目录"), "确认后目录行未更新");
    assert(pick("乱马1/2 第三季").querySelector("small").textContent === "已开启自动下载", "确认后列表仍显示待命名");
    results.push("撞名与保留名边输入边拦截，确认后保存并显示已确认目录");

    pick("未选发布组").click();
    assert(host.querySelector(".ml-download-folder-issue").textContent.includes("请先选定发布组") &&
      ![...host.querySelectorAll("button")].some(b => b.textContent === "命名…"), "未选发布组时不应提供命名入口");
    results.push("未选定发布组时只提示先选发布组");

    pick("冰之城墙 第二季").click();
    assert(host.textContent.includes("按 Bangumi 中文名自动命名") && !host.querySelector(".ml-download-directory-control input"), "自动目录未显示为只读路径");
    [...host.querySelectorAll("a")].find(a => a.textContent === "改为自定义路径").click();
    const custom = host.querySelector(".ml-download-directory-control input");
    assert(custom && custom.value === data.works[2].rules.folder && host.textContent.includes("保存后改用自定义路径"), "改为自定义路径未出现输入框");
    assert(!panel.saveButton.disabled, "改为自定义路径后未标为未保存更改");
    results.push("自动目录可改为自定义路径，保存前标为未保存");

    pick("旧作品").click();
    const legacy = host.querySelector(".ml-download-directory-control input");
    assert(legacy && legacy.value === P.join(root, "旧目录"), "旧作品目录不应改为自动命名");
    data.works[4].rules.bangumiId = 999; for (const fn of engine.listeners) fn();
    assert(panel.saveButton.disabled || !data.works[4].rules.enabled, "引擎写入条目编号后草稿被误判为有改动");
    results.push("旧作品保持原目录输入，引擎维护的字段不触发未保存提示");
    panel.nameFolder("3"); await tick();
    assert(modal(), "命名弹窗未打开");
    panel.dispose(); await tick();
    assert(!modal(), "面板销毁后命名弹窗仍然打开");
    results.push("面板销毁时关闭命名弹窗");
    return { passed: results.length, results };
  } finally {
    doc.querySelectorAll(".modal-container").forEach(m => { if (m.querySelector(".ml-folder-name")) m.remove(); });
    panel.dispose?.(); host.remove();
  }
}
