"use strict";
const path = require("node:path"),
  M = require("./download-model"),
  { LABELS } = require("./download-engine"),
  { LibraryError } = require("./core");
const clone = value => JSON.parse(JSON.stringify(value));
function el(parent, tag, text, cls) {
  return parent.createEl(tag, { ...(text != null ? { text } : {}), ...(cls ? { cls } : {}) });
}
function button(parent, text, fn) {
  const b = el(parent, "button", text);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}
class DownloadPanel {
  constructor(panel) {
    this.panel = panel;
    this.plugin = panel.plugin;
    this.engine = this.plugin.downloads;
    this.root = panel.downloadEl;
    this.drafts = new Map();
    this.saving = new Map();
    this.advancedOpen = new Set();
    this.selected = null;
    this.page = 1;
    this.size = 15;
    this.listener = () => this.refresh();
    this.engine.listeners.add(this.listener);
  }
  dispose() {
    this.disposed = true;
    this.folderModal?.close();
    this.engine.listeners.delete(this.listener);
  }
  // 目录状态由引擎维护：每次读取草稿都同步已存值，用户正在改自定义路径时保留草稿目录。
  draft(work) {
    if (!this.drafts.has(work.id)) this.drafts.set(work.id, { id: work.id, name: work.name, rules: clone(work.rules) });
    const d = this.drafts.get(work.id);
    d.rules = M.mergeFolderFields(d.rules, work.rules);
    return d;
  }
  showError(error) {
    this.plugin.logger?.record("operation.failed", { operation: "download", code: "DOWNLOAD_ACTION_FAILED" });
    this.plugin.notify?.(
      error instanceof LibraryError ? error.message : "下载操作未完成，请检查网络或文件权限后重试",
      true
    );
  }
  async run(fn) {
    try {
      return await fn();
    } catch (error) {
      if (!this.disposed) this.showError(error);
    }
  }
  async request(options) {
    try {
      return await this.engine.request(options);
    } catch {
      /* 请求服务已显示脱敏错误，草稿继续保留。 */
    }
  }
  inspect(discover = false) {
    return this.run(async () => {
      const work = this.engine.data.works[this.selected];
      if (!work) return this.request({ preview: true });
      const snapshot = clone(this.draft(work));
      M.validateRules(snapshot.rules);
      await this.request({ preview: true, workId: work.id, override: snapshot, discover });
    });
  }
  saveCurrent(work, draft, { start = false, stop = false, localOnly = false } = {}) {
    if (this.saving.has(work.id)) return this.saving.get(work.id);
    const snapshot = clone(stop ? work : draft);
    snapshot.rules.enabled = work.rules.enabled;
    if (start) snapshot.rules.enabled = true;
    if (stop) snapshot.rules.enabled = false;
    if (localOnly) snapshot.rules.enabled = work.rules.enabled;
    const pending = (async () => {
      await Promise.resolve();
      try {
        await this.engine.saveRules(work.id, snapshot.name, snapshot.rules, { download: !localOnly });
        draft.rules.enabled = snapshot.rules.enabled;
        return true;
      } catch (error) {
        if (!this.disposed) this.showError(error);
        return false;
      } finally {
        this.saving.delete(work.id);
        this.refresh();
      }
    })();
    this.saving.set(work.id, pending);
    this.updateActions();
    return pending;
  }
  refresh() {
    if (this.disposed || this.root.hidden) return;
    this.renderWorks();
    const active = this.root.ownerDocument.activeElement;
    if (
      this.editor?.isConnected ||
      this.root.querySelector(".ml-download-more[open]") ||
      this.root.contains(active?.closest?.("input,select,summary"))
    ) {
      this.updateActions();
      if (!this.editor?.isConnected && !this.rowsRoot?.contains(active)) this.renderRows();
    } else this.render();
  }
  updateActions() {
    const saving = this.saving.has(this.selected),
      busy = !!this.engine.running,
      work = this.engine.data.works[this.selected],
      draft = work && this.draft(work),
      paused = this.plugin.settings?.autoDownloads === false;
    const dirty =
      work &&
      JSON.stringify({ name: draft.name, rules: M.userRules(draft.rules) }) !==
        JSON.stringify({ name: work.name, rules: M.userRules(work.rules) });
    if (this.saveButton) {
      this.saveButton.disabled = saving || (!!work?.rules.enabled && !dirty);
      this.saveButton.textContent = saving
        ? "保存中…"
        : !work?.rules.enabled
          ? paused
            ? "打开自动下载设置"
            : "开始自动下载"
          : "保存更改";
    }
    if (this.refreshButton) this.refreshButton.disabled = busy;
    if (this.previewButton) {
      this.previewButton.disabled = busy;
      this.previewButton.title = "只检查当前作品的本地文件和任务，不开始下载";
    }
    if (this.stopButton) this.stopButton.disabled = saving || !work?.rules.enabled;
    if (this.localSaveButton) this.localSaveButton.disabled = saving || !!work?.rules.enabled;
    if (this.workState) {
      this.workState.textContent = paused
        ? "全局自动下载已关闭"
        : work?.rules.folderSource === "pending"
          ? "待命名，未开始下载"
          : work?.rules.enabled
          ? "已开启自动下载"
          : "尚未开启自动下载";
      this.workState.classList.toggle("is-enabled", !paused && !!work?.rules.enabled);
      const model = this.engine.smartPlan?.models
        ?.filter(m => m.workId === work?.id)
        .sort((a, b) => a.expectedAt - b.expectedAt)[0];
      this.workState.title = model
        ? `预计下一集发布：${new Date(model.expectedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", weekday: "short", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}（UTC+8）\n依据${model.samples}集实际发布时间，${model.confidence === "high" ? "稳定样本" : "样本较少"}；预测仅供检查调度`
        : this.plugin.settings?.smartDownloads === false
          ? "使用常规检查周期"
          : "自动积累发布时间样本，样本不足时使用常规检查周期";
    }
    if (this.feedback) {
      this.feedback.textContent = saving
        ? "正在保存设置…"
        : paused
          ? "全局自动下载已关闭，现有下载和做种继续"
          : dirty
            ? "有未保存的更改"
            : busy
              ? this.engine.progress || "后台处理中，可继续设置其他作品"
              : work?.rules.enabled
                ? "设置已保存，后续更新会自动下载"
                : "选择发布组和下载目录后，即可开始自动下载";
      this.feedback.classList.toggle("is-dirty", !!dirty);
    }
    if (this.saveButton)
      this.saveButton.title = work?.rules.enabled
        ? "保存当前作品的更改，不影响其他作品"
        : "保存设置并下载已选择且本地缺少的资源，后续更新继续自动下载";
  }
  input(parent, label, value, onChange, placeholder = "") {
    const wrap = el(parent, "label", null, "ml-download-field");
    el(wrap, "span", label);
    const i = el(wrap, "input");
    i.type = "text";
    i.value = value || "";
    i.placeholder = placeholder;
    i.addEventListener("input", () => {
      onChange(i.value);
      this.updateActions();
    });
    return i;
  }
  select(parent, label, value, values, onChange) {
    const wrap = el(parent, "label", null, "ml-download-field");
    el(wrap, "span", label);
    const s = el(wrap, "select");
    for (const [v, text] of values) {
      const o = el(s, "option", text);
      o.value = v;
    }
    s.value = value;
    s.addEventListener("change", () => {
      onChange(s.value);
      this.updateActions();
    });
    return s;
  }
  renderWorks() {
    if (!this.workList) return;
    this.workList.empty();
    const query = (this.searchQuery || "").trim().toLowerCase();
    const works = Object.values(this.engine.data.works)
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
      .filter(w => w.name.toLowerCase().includes(query));
    for (const work of works) {
      const b = button(this.workList, work.name, () => {
        this.selected = work.id;
        this.page = 1;
        this.render();
      });
      b.classList.toggle("is-active", work.id === this.selected);
      b.setAttribute("aria-pressed", String(work.id === this.selected));
      el(b, "small", work.rules.folderSource === "pending" ? "待命名" : work.rules.enabled ? "已开启自动下载" : "尚未开启");
    }
    if (!works.length) el(this.workList, "p", "没有匹配作品", "ml-muted");
  }
  render() {
    if (this.disposed) return;
    const previous = this.root.querySelector(".ml-download-body"),
      scroll = this.renderedWork === this.selected ? previous?.scrollTop || 0 : 0,
      details = this.root.querySelector(".ml-download-advanced");
    if (details && this.renderedWork) {
      if (details.open) this.advancedOpen.add(this.renderedWork);
      else this.advancedOpen.delete(this.renderedWork);
    }
    const e = this.engine;
    this.root.empty();
    const top = el(this.root, "div", null, "ml-download-heading");
    el(top, "h1", "下载管理");
    const summary = el(
      top,
      "span",
      `${Object.keys(e.data.works).length} 部作品 · ${Object.keys(e.data.resources).length} 个资源`,
      "ml-muted"
    );
    const actions = el(top, "div", null, "ml-download-actions");
    button(actions, "打开下载总目录", () => this.run(() => this.plugin.openDownloadFolder()));
    this.refreshButton = button(actions, "刷新资源", () => this.inspect(true));
    if (e.lastRun)
      summary.textContent += ` · 上次更新 ${new Date(e.lastRun).toLocaleTimeString("zh-CN", { hour12: false })}`;
    const works = Object.values(e.data.works).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    if (!works.length) {
      el(this.root, "p", e.running ? "正在识别RSS中的作品…" : "尚未载入作品，请在插件设置选择RSS后刷新。", "ml-muted");
      this.updateActions();
      return;
    }
    if (!e.data.works[this.selected]) this.selected = works[0].id;
    const grid = el(this.root, "div", null, "ml-download-layout"),
      aside = el(grid, "aside", null, "ml-download-works"),
      body = el(grid, "section", null, "ml-download-body");
    const search = el(aside, "input", null, "ml-download-work-search");
    search.type = "search";
    search.placeholder = "搜索作品";
    search.value = this.searchQuery || "";
    search.setAttribute("aria-label", "搜索下载作品");
    search.addEventListener("input", () => {
      this.searchQuery = search.value;
      this.renderWorks();
    });
    this.workList = el(aside, "div", null, "ml-download-work-list");
    this.renderWorks();
    const work = e.data.works[this.selected],
      d = this.draft(work),
      heading = el(body, "div", null, "ml-download-work-heading"),
      intro = el(heading, "div");
    el(intro, "h2", work.name);
    this.workState = el(intro, "span", "", "ml-download-work-state");
    const more = el(heading, "details", null, "ml-download-more");
    el(more, "summary", "更多 ···");
    const menu = el(more, "div", null, "ml-download-menu");
    this.previewButton = button(menu, "检查下载状态", () => {
      more.open = false;
      this.inspect(false);
    });
    this.localSaveButton = button(menu, "仅保存设置（不开启）", () => {
      more.open = false;
      this.saveCurrent(e.data.works[work.id], d, { localOnly: true });
    });
    this.stopButton = button(menu, "关闭自动下载", () => {
      more.open = false;
      this.saveCurrent(e.data.works[work.id], d, { stop: true });
    });
    this.stopButton.title = "不再添加下载；现有任务继续下载和做种";
    button(menu, "自动下载设置", () => {
      more.open = false;
      this.run(() => this.plugin.openDownloadSettings());
    });
    const filtersChanged = () => {
        this.page = 1;
        this.renderRows();
      },
      form = el(body, "div", null, "ml-download-form ml-download-primary");
    const groups = [
      ...new Set(
        [
          d.rules.group,
          ...Object.values(e.data.resources)
            .filter(r => r.workId === work.id)
            .map(r => r.group)
        ].filter(Boolean)
      )
    ].sort((a, b) => a.localeCompare(b, "zh-CN"));
    this.select(form, "发布组", d.rules.group, [["", "全部发布组"], ...groups.map(g => [g, g])], value => {
      d.rules.group = value;
      filtersChanged();
    });
    this.renderFolder(form, work, d);
    const advanced = el(body, "details", null, "ml-download-advanced");
    advanced.open = this.advancedOpen.has(work.id);
    el(advanced, "summary", "更多设置");
    advanced.addEventListener("toggle", () => {
      if (advanced.open) this.advancedOpen.add(work.id);
      else this.advancedOpen.delete(work.id);
    });
    const extra = el(advanced, "div", null, "ml-download-form");
    this.input(extra, "作品名称", d.name, value => (d.name = value));
    this.input(
      extra,
      "文件名称模板",
      d.rules.nameTemplate,
      value => (d.rules.nameTemplate = value),
      "留空保留原文件名；支持{作品名}、{集数}、{发布组}"
    );
    this.input(
      extra,
      "包含关键词",
      d.rules.include,
      value => {
        d.rules.include = value;
        filtersChanged();
      },
      "空格分隔，需全部包含"
    );
    this.input(
      extra,
      "排除关键词",
      d.rules.exclude,
      value => {
        d.rules.exclude = value;
        filtersChanged();
      },
      "空格分隔，任一命中则排除"
    );
    const tools = el(body, "div", null, "ml-download-resource-heading");
    el(tools, "h3", "资源");
    this.resourceSummary = el(tools, "span", "", "ml-muted");
    this.rowsRoot = el(body, "div", null, "ml-download-table-wrap");
    this.renderRows();
    const footer = el(this.root, "div", null, "ml-download-footer");
    this.feedback = el(footer, "span", "", "ml-muted");
    this.feedback.setAttribute("role", "status");
    const controls = el(footer, "div", null, "ml-download-actions");
    this.saveButton = button(controls, "", () => {
      const current = e.data.works[work.id];
      if (!current.rules.enabled && this.plugin.settings?.autoDownloads === false)
        this.run(() => this.plugin.openDownloadSettings());
      else this.saveCurrent(current, d, { start: !current.rules.enabled });
    });
    this.saveButton.classList.add("ml-download-save");
    const unresolved = Object.values(e.data.resources).filter(r => !r.workId).length;
    if (unresolved) el(body, "p", `${unresolved} 个资源暂未识别到作品，后续刷新会继续尝试，暂不下载。`, "ml-muted");
    this.updateActions();
    body.scrollTop = scroll;
    this.renderedWork = this.selected;
  }
  renderRows() {
    if (!this.rowsRoot) return;
    const e = this.engine,
      work = e.data.works[this.selected];
    if (!work) return;
    const d = this.draft(work),
      all = M.choices(e.data, { ...work, rules: { ...d.rules, enabled: true } }),
      rows = all.filter(row => M.matchesFilters(row.resource, d.rules));
    if (this.resourceSummary) this.resourceSummary.textContent = `匹配 ${rows.length} / ${all.length}`;
    rows.sort(
      (a, b) =>
        (+b.resource.episode || 0) - (+a.resource.episode || 0) || b.resource.title.localeCompare(a.resource.title)
    );
    const max = Math.max(1, Math.ceil(rows.length / this.size));
    this.page = Math.max(1, Math.min(this.page, max));
    this.rowsRoot.empty();
    const table = el(this.rowsRoot, "table", null, "ml-download-table"),
      head = el(table, "thead"),
      hr = el(head, "tr");
    for (const label of ["选择", "集数与版本", "下载状态", "操作"]) el(hr, "th", label);
    const tbody = el(table, "tbody");
    for (const row of rows.slice((this.page - 1) * this.size, this.page * this.size)) {
      const r = row.resource,
        o = d.rules.overrides[r.id] || {},
        tr = el(tbody, "tr"),
        choose = el(tr, "td"),
        c = el(choose, "input");
      c.type = "checkbox";
      c.checked = !o.ignore && (o.selected === true || row.reason === "eligible");
      c.setAttribute("aria-label", `下载${r.title}`);
      c.addEventListener("change", () => {
        d.rules.overrides[r.id] = { ...o, selected: c.checked, ignore: !c.checked };
        if (c.checked && r.episode)
          for (const other of rows.filter(x => x.resource.episode === r.episode && x.resource.id !== r.id))
            d.rules.overrides[other.resource.id] = {
              ...d.rules.overrides[other.resource.id],
              selected: false,
              ignore: true
            };
        this.renderRows();
      });
      const title = el(tr, "td"),
        lead = el(title, "div", null, "ml-download-resource-lead");
      el(lead, "strong", r.episode ? `第 ${r.episode} 集` : "集数未识别", "ml-download-episode");
      el(lead, "span", r.group, "ml-download-group");
      if (r.revision !== "1") el(lead, "span", `V${r.revision}`, "ml-download-group");
      const filename = el(title, "div", r.title, "ml-download-resource-title");
      filename.title = r.title;
      if (o.name || o.folder) el(title, "small", `${o.name || "保留原名"} · ${o.folder || "作品默认目录"}`, "ml-muted");
      const observed = e.rows.find(
        x => x.resource.id === r.id && JSON.stringify(x.work?.rules) === JSON.stringify(d.rules)
      );
      let state = observed?.inspected
          ? observed.status
          : row.reason !== "eligible"
            ? row.reason
            : observed?.status || "待检查",
        label = LABELS[state] || state;
      if (state === "complete") {
        const task = observed?.task;
        label = task
          ? /^(uploading|stalledUP|forcedUP)$/.test(task.state)
            ? "做种中"
            : task.state === "queuedUP"
              ? "等待做种"
              : /^(stopped|paused)/.test(task.state)
                ? "已下载 · 已停止"
                : "已下载"
          : "本地已有";
      }
      if (state === "missing") label = "等待下载";
      if (state === "verify") label = "本地已有，待校验";
      const status = el(tr, "td", label, "ml-download-resource-status");
      status.dataset.state = state;
      if (observed?.detail) status.title = observed.detail;
      if (observed?.task?.progress === 1 && Number.isFinite(observed.task.ratio)) {
        const task = observed.task,
          target = task.max_ratio ?? task.ratio_limit,
          limit = target === -1 ? "不限" : Number.isFinite(target) && target >= 0 ? String(target) : "";
        el(
          status,
          "small",
          `分享率 ${task.ratio === -1 ? "∞" : task.ratio.toFixed(2)}${limit ? ` / ${limit}` : ""}`,
          "ml-muted"
        );
      }
      if (row.reason === "ignored" && observed?.inspected) el(status, "small", "已忽略", "ml-muted");
      if (observed?.task && observed.status === "downloading")
        el(status, "small", `${Math.round(observed.task.progress * 100)}%`, "ml-muted");
      const edit = el(tr, "td");
      button(edit, o.name || o.folder ? "已设置" : "设置", () => this.editResource(r));
    }
    if (!rows.length) {
      const tr = el(tbody, "tr"),
        td = el(tr, "td", all.length ? "没有匹配资源，请调整发布组或关键词" : "暂无资源");
      td.colSpan = 4;
    }
    const pages = el(this.rowsRoot, "div", null, "ml-download-pagination");
    el(
      pages,
      "span",
      `${rows.length ? (this.page - 1) * this.size + 1 : 0}–${Math.min(this.page * this.size, rows.length)} / ${rows.length}`,
      "ml-muted"
    );
    button(pages, "上一页", () => {
      this.page--;
      this.renderRows();
    }).disabled = this.page <= 1;
    el(pages, "span", `${this.page} / ${max}`);
    button(pages, "下一页", () => {
      this.page++;
      this.renderRows();
    }).disabled = this.page >= max;
    this.updateActions();
  }
  renderFolder(form, work, d) {
    const source = d.rules.folderSource || "custom";
    if (source === "custom") {
      const folder = this.input(form, "下载目录", d.rules.folder, value => (d.rules.folder = value));
      const controls = el(folder.parentElement, "div", null, "ml-download-directory-control");
      controls.appendChild(folder);
      button(controls, "打开文件夹", () => this.run(() => this.plugin.openDownloadFolder(d.rules.folder)));
      if ((work.rules.folderSource || "custom") !== "custom")
        el(folder.parentElement, "small", "保存后改用自定义路径，不再自动命名", "ml-muted ml-download-folder-hint");
      return;
    }
    const wrap = el(form, "div", null, "ml-download-field ml-download-folder");
    wrap.dataset.folderSource = source;
    el(wrap, "span", "下载目录");
    const controls = el(wrap, "div", null, "ml-download-directory-control");
    if (source === "pending") {
      const candidate = d.rules.folderCandidate,
        issue = d.rules.folderIssue || "目录名称待确认";
      el(controls, "p", `⚠ ${candidate ? `“${candidate}”${issue}，不能作为单层文件夹` : issue}`, "ml-download-folder-issue");
      if (issue !== "请先选定发布组") this.nameButton = button(controls, "命名…", () => this.nameFolder(work.id));
      return;
    }
    el(controls, "code", d.rules.folder, "ml-download-folder-path");
    button(controls, "打开文件夹", () => this.run(() => this.plugin.openDownloadFolder(d.rules.folder)));
    const hint = el(wrap, "small", source === "auto" ? "按 Bangumi 中文名自动命名 · " : "已确认的目录 · ", "ml-muted ml-download-folder-hint");
    const custom = el(hint, "a", "改为自定义路径");
    custom.href = "#";
    custom.addEventListener("click", event => {
      event.preventDefault();
      d.rules.folderSource = "custom";
      this.render();
    });
  }
  // 命名弹窗：预填原始名称，边输入边校验；确认后才保存，取消保持待命名。
  nameFolder(id) {
    const panel = this, engine = this.engine, Modal = this.plugin.Modal;
    if (!Modal) return;
    const work = () => engine.data.works[id];
    class FolderModal extends Modal {
      onOpen() {
        const w = work(), rules = w.rules;
        this.setTitle("为下载目录命名");
        const body = this.contentEl.createDiv({ cls: "ml-folder-name" });
        const row = (label, value) => {
          const line = body.createDiv({ cls: "ml-folder-name-row" });
          line.createSpan({ text: label, cls: "ml-muted" });
          line.createSpan({ text: value });
        };
        row("Bangumi 中文名", engine.titles.get(rules.bangumiId) || "未取得");
        row("发布组", rules.group || "未选定");
        row("无法直接使用", rules.folderIssue || "—");
        const label = body.createEl("label", { cls: "ml-folder-name-input" });
        label.createSpan({ text: "文件夹名称" });
        const input = label.createEl("input", { type: "text" });
        input.value = rules.folderCandidate || "";
        const message = body.createDiv({ cls: "ml-folder-name-message" });
        const target = body.createDiv({ cls: "ml-folder-name-row" });
        target.createSpan({ text: "保存位置", cls: "ml-muted" });
        const where = target.createSpan();
        const actions = body.createDiv({ cls: "ml-download-actions" });
        const cancel = actions.createEl("button", { text: "取消" });
        cancel.type = "button";
        cancel.addEventListener("click", () => this.close());
        const confirm = actions.createEl("button", { text: "确认并保存", cls: "mod-cta" });
        confirm.type = "button";
        const check = () => {
          const value = input.value,
            current = work();
          if (!current) return this.close();
          const issue = M.folderIssue(value) || M.folderConflict(path.join(engine.root, value), current, engine.data.works);
          message.textContent = issue ? `✕ ${issue}` : "✓ 可以使用";
          message.classList.toggle("is-error", !!issue);
          where.textContent = path.join(engine.root, value || "<文件夹名称>");
          confirm.disabled = !!issue;
        };
        input.addEventListener("input", check);
        input.addEventListener("keydown", event => { if (event.key === "Enter" && !confirm.disabled) confirm.click(); });
        confirm.addEventListener("click", async () => {
          confirm.disabled = true;
          await panel.run(() => engine.confirmFolder(id, input.value));
          if (work()?.rules.folderSource === "confirmed") this.close();
          else check();
        });
        check();
        input.focus();
      }
      onClose() {
        this.contentEl.empty();
        if (panel.folderModal === this) panel.folderModal = null;
        if (!panel.disposed) panel.refresh();
      }
    }
    this.folderModal = new FolderModal(this.plugin.app);
    this.folderModal.open();
  }
  editResource(resource) {
    this.editor?.remove();
    const work = this.engine.data.works[this.selected],
      d = this.draft(work),
      o = { ...d.rules.overrides[resource.id] };
    const box = el(this.rowsRoot, "div", null, "ml-download-override");
    this.editor = box;
    el(box, "h3", "单条资源设置");
    el(box, "p", resource.title, "ml-muted");
    const fields = el(box, "div", null, "ml-download-form");
    this.input(fields, "保存目录", o.folder || "", value => (o.folder = value), d.rules.folder);
    this.input(fields, "名称 / 文件名", o.name || "", value => (o.name = value), "留空保留原名，单文件可改名");
    const label = el(box, "label"),
      ignore = el(label, "input");
    ignore.type = "checkbox";
    ignore.checked = !!o.ignore;
    label.appendText(" 忽略此资源");
    const actions = el(box, "div", null, "ml-download-actions");
    button(actions, "应用", () => {
      o.ignore = ignore.checked;
      if (o.ignore) o.selected = false;
      d.rules.overrides[resource.id] = o;
      this.renderRows();
    });
    button(actions, "取消", () => box.remove());
  }
}
module.exports = { DownloadPanel };
