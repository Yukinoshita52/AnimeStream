"use strict";

module.exports = function createLibraryUi({ ItemView, setIcon, Notice, Scope }) {
  const D = require("./collection-data");
  const { EpisodeMenu } = require("./episode-menu");
  const Airing = require("./episode-airing");
  const PlaybackUi = require("./playback-ui");
  const STATUS_LABELS = { 1: "计划", 2: "完成", 3: "进行中", 4: "搁置", 5: "抛弃", 全部: "全部" };
  const GROUPS = { 0: "本篇", 1: "特别篇", 2: "片头曲", 3: "片尾曲", 4: "预告", 5: "其他", 6: "其他" };
  const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const PAGE = 24;
  let panelSequence = 0, dropdownSequence = 0;

  function button(parent, text, action, cls = "") {
    const el = parent.createEl("button", { text, cls });
    el.type = "button";
    el.addEventListener("click", action);
    return el;
  }

  // 自定义下拉：收起时与其他控件同高同样式，展开列表可查找、可滚动；键盘支持方向键、回车、Esc。
  // 焦点留在列表框（或查找框）上，方向键只移动 aria-activedescendant 指向的当前项，不受 Obsidian 焦点处理影响。
  // 外层元素提供 value 与 change 事件，与原生 select 的用法一致。
  // keymap 存在时，展开期间压入 Obsidian 按键作用域：方向键、回车、Esc 由下拉处理，不被全局快捷键（如文件列表导航）接管。
  function dropdown(parent, { cls, name, label, searchable = false, onChange, keymap = null }) {
    const doc = parent.ownerDocument;
    const wrap = parent.createDiv({ cls: `ml-dropdown ${cls}` });
    const trigger = wrap.createEl("button", { cls: "ml-drop", attr: { type: "button", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-label": label } });
    trigger.createSpan({ cls: "ml-drop-key", text: name });
    const shown = trigger.createSpan({ cls: "ml-drop-value" }), shownCount = trigger.createSpan({ cls: "ml-drop-count" });
    icon(trigger, "chevron-down");
    const menu = wrap.createDiv({ cls: "ml-drop-menu" });
    menu.hidden = true;
    const find = searchable ? menu.createEl("input", { cls: "ml-drop-find", attr: { type: "search", placeholder: "查找标签", "aria-label": `在${label}中查找` } }) : null;
    const list = menu.createDiv({ cls: "ml-drop-list", attr: { role: "listbox", "aria-label": label, tabindex: "0" } });
    const uid = `ml-drop-${++dropdownSequence}`;
    let options = [], value = "", outside = null, active = null, scope = null;
    const items = () => [...list.querySelectorAll(".ml-drop-option:not([hidden])")];
    const activate = row => {
      active?.classList.remove("is-active"); active = row || null;
      if (active) { active.classList.add("is-active"); active.scrollIntoView?.({ block: "nearest" }); (find || list).setAttribute("aria-activedescendant", active.id); }
      else (find || list).removeAttribute("aria-activedescendant");
    };
    const close = (focus = false) => {
      if (menu.hidden) return;
      menu.hidden = true; trigger.setAttribute("aria-expanded", "false");
      doc.removeEventListener("pointerdown", outside, true); outside = null;
      if (scope) { keymap.popScope(scope); scope = null; }
      if (focus && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
    const choose = next => {
      close(true);
      if (next === value) return;
      value = next; paint();
      wrap.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true }));
    };
    const paint = () => {
      const current = options.find(o => o.value === value) || options[0];
      shown.textContent = current?.text || ""; shownCount.textContent = current?.count ?? "";
      trigger.setAttribute("aria-label", `${label}：${current?.text || "未选择"}${current?.count != null ? `，${current.count}` : ""}`);
      list.empty();
      active = null;
      options.forEach((o, i) => {
        const row = list.createDiv({ cls: `ml-drop-option${o.value === value ? " is-selected" : ""}`, attr: { role: "option", id: `${uid}-${i}`, "aria-selected": String(o.value === value) } });
        row.dataset.value = o.value;
        row.createSpan({ cls: "ml-drop-check", attr: { "aria-hidden": "true" } });
        row.createSpan({ cls: "ml-drop-text", text: o.text });
        if (o.count != null) row.createSpan({ cls: "ml-drop-num", text: String(o.count) });
        row.addEventListener("click", () => choose(o.value));
        row.addEventListener("pointermove", () => { if (active !== row) activate(row); });
      });
      if (find) filter();
      // 展开期间被外部重画（如后台刷新）时，恢复当前项，键盘操作不中断。
      if (!menu.hidden && !find) activate(list.querySelector(".is-selected") || items()[0]);
    };
    const filter = () => {
      const q = find.value.trim().toLocaleLowerCase();
      for (const row of list.children) row.hidden = !!q && !row.querySelector(".ml-drop-text")?.textContent.toLocaleLowerCase().includes(q);
      if (!active || active.hidden) activate(items()[0]);
    };
    const open = () => {
      if (!menu.hidden) return;
      menu.hidden = false; trigger.setAttribute("aria-expanded", "true");
      outside = event => { if (!wrap.isConnected || !wrap.contains(event.target)) close(); };
      doc.addEventListener("pointerdown", outside, true);
      if (keymap && Scope) {
        scope = new Scope();
        for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "Escape"])
          scope.register([], key, event => { if (!handle(event)) return true; event.mlHandled = true; return false; });
        keymap.pushScope(scope);
      }
      if (find) { find.value = ""; filter(); }
      activate(list.querySelector(".is-selected") || items()[0]);
      (find || list).focus({ preventScroll: true });
    };
    trigger.addEventListener("click", () => menu.hidden ? open() : close(true));
    trigger.addEventListener("keydown", event => { if (event.key === "ArrowDown") { event.preventDefault(); open(); } });
    find?.addEventListener("input", filter);
    // 返回 true 表示按键已由下拉处理；查找框里的 Home / End 留给光标移动。
    const handle = event => {
      const rows = items(), at = rows.indexOf(active);
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return true; }
      if ((event.key === "Home" || event.key === "End") && doc.activeElement === find) return false;
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        const index = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
          : event.key === "ArrowDown" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1);
        activate(rows[index]);
        return true;
      }
      if (event.key === "Enter" && active && !active.hidden) { event.preventDefault(); event.stopPropagation(); choose(active.dataset.value); return true; }
      if (event.key === "Tab") close();
      return false;
    };
    menu.addEventListener("keydown", event => { if (!event.mlHandled) handle(event); });
    // 焦点离开下拉（切到命令面板、窗口失焦等）时收起，并弹出按键作用域。
    wrap.addEventListener("focusout", event => { if (!event.relatedTarget || !wrap.contains(event.relatedTarget)) close(); });
    Object.defineProperty(wrap, "value", { get: () => value, set: next => { value = String(next); paint(); } });
    wrap.addEventListener("change", () => onChange?.(value));
    return {
      el: wrap, trigger, close,
      get value() { return value; },
      set(next, selected) { options = next; value = String(selected); paint(); },
      focus() { trigger.focus({ preventScroll: true }); }
    };
  }

  function icon(parent, name) {
    if (!setIcon) return;
    const el = parent.createSpan({ cls: "ml-icon", attr: { "aria-hidden": "true" } });
    setIcon(el, name);
  }

  // 面板记住已解析的封面地址：重建卡片时直接插入图片，不再回到加载占位。
  function cover(parent, fm, panel, large = false, onSource = null) {
    const el = parent.createDiv({ cls: `ml-cover${large ? " ml-cover-large" : ""}` });
    const initial = Array.from(String(fm.title || fm.original_title || "").trim())[0] || "";
    el.createSpan({ text: initial, cls: "ml-cover-fallback", attr: { "aria-hidden": "true" } });
    let url;
    try { url = new URL(fm.cover || ""); } catch { return el; }
    if (url.protocol !== "https:" || url.username || url.password) return el;
    el.dataset.coverUrl = url.href;
    const original = url.href, thumb = large ? null : panel.plugin.coverModule?.thumbnailUrl?.(original) || null,
      target = thumb || original;
    const sources = panel.coverSources ||= new Map();
    const load = value => panel.plugin.coverSource ? panel.plugin.coverSource(value, fm) : value;
    const show = (source, fallback = !!thumb) => {
      const image = el.createEl("img", { attr: { src: source, alt: `${fm.title || "条目"}封面`, loading: "lazy", referrerpolicy: "no-referrer" } });
      image.addEventListener("error", () => {
        image.remove();
        if (sources.get(target) === source) sources.delete(target);
        // 关闭封面缓存时缩略图地址直接给到图片，加载失败后改用原图一次。
        if (!fallback || panel.disposed || !panel.el.contains(el)) return;
        Promise.resolve(load(original)).then(next => {
          if (next && next !== source && !panel.disposed && panel.el.contains(el)) { sources.set(target, next); show(next, false); }
        }).catch(() => {});
      }, { once: true });
      if (onSource) image.addEventListener("load", () => { if (!panel.disposed && image.isConnected) onSource(source); }, { once: true });
    };
    if (sources.has(target)) { show(sources.get(target)); return el; }
    el.addClass("is-loading");
    Promise.resolve().then(() => {
      if (panel.disposed || !panel.el.contains(el)) return null;
      // 缩略图取不到时回退原图，不因此显示空白。
      return Promise.resolve(load(target)).then(source => source || (thumb ? load(original) : null));
    }).then(source => {
      if (panel.disposed || !panel.el.contains(el)) return;
      el.removeClass("is-loading");
      if (!source) return;
      sources.set(target, source);
      show(source);
    }).catch(() => { if (!panel.disposed && panel.el.contains(el)) el.removeClass("is-loading"); });
    return el;
  }

  class LibraryPanel {
    constructor(plugin, el, owner) {
      Object.assign(this, { plugin, el, owner });
      this.entries = [];
      this.filter = "全部";
      this.typeFilter = 0;
      this.bookDraft = {};
      this.query = "";
      this.tag = "";
      this.sort = "collected";
      this.sortDirection = "desc";
      this.limit = PAGE;
      this.screen = "library";
      this.broadcastDay = 0;
      this.selectedId = null;
      this.detail = null;
      this.pending = false;
      this.disposed = false;
      this.sequence = 0;
      this.uid = `ml-panel-${++panelSequence}`;
      this.episodeGroup = 0;
      this.infoExpanded = false;
      this.commentExpanded = false;
      this.subjectTab = "progress";
    }
    async mount() {
      this.plugin.panels.add(this);
      this.owner.register(() => this.dispose());
      this.el.empty();
      this.el.addClass("ml-bangumi");
      this.episodeMenu = new EpisodeMenu(this, { button, icon });
      this.el.scrollTop = 0;
      const header = this.el.createDiv({ cls: "ml-topbar" });
      const brand = button(header, "AnimeStream", () => this.showList(), "ml-brand");
      brand.setAttribute("aria-label", "回到我的收藏");
      this.viewTabs = header.createEl("nav", { cls: "ml-view-tabs", attr: { "aria-label": "看板页面" } });
      const tabs = [["library", "收藏", () => this.showList()]];
      if (this.plugin.historyUi || this.plugin.heatmapUi) tabs.push(["timeline", "回顾", () => this.showTimeline()]);
      if (this.plugin.downloads) tabs.push(["downloads", "下载", () => this.showDownloads()]);
      for (const [screen, text, action] of tabs) button(this.viewTabs, text, action, "ml-view-tab").dataset.screen = screen;
      this.reviewEl = this.el.createEl("section", { cls: "ml-review-region", attr: { "aria-label": "回顾" } });
      if (this.plugin.heatmapUi) {
        this.heatmap = new this.plugin.heatmapUi.Heatmap(this.plugin, this.reviewEl.createEl("section", { cls: "ml-activity-region" }), { setIcon });
        this.heatmap.render();
      }
      this.completionEl = this.reviewEl.createEl("section", { cls: "ml-completion-region", attr: { "aria-label": "多次完成时间轴" } });
      this.broadcastEl = this.el.createEl("section", { cls: "ml-broadcast-region", attr: { "aria-label": "每日放送时间表" } });
      this.downloadEl = this.el.createEl("section", { cls: "ml-download-region", attr: { "aria-label": "下载管理" } });
      if (this.plugin.downloads) this.downloadPanel = new this.plugin.downloadUi.DownloadPanel(this);
      this.reviewEl.hidden = this.broadcastEl.hidden = this.downloadEl.hidden = true;
      this.layout = this.el.createDiv({ cls: "ml-layout" });
      this.content = this.layout.createDiv({ cls: "ml-content" });
      this.content.createEl("p", { text: "正在读取你的收藏…", cls: "ml-muted" });
      try {
        this.entries = await this.plugin.notes();
        if (this.disposed) return;
        this.showList();
        this.plugin.refreshBroadcast?.();
      } catch (e) { this.showError(e); }
    }
    closeDropdowns() { for (const d of [this.typeSelect, this.tagSelect, this.sortSelect]) d?.close?.(); }
    dispose() {
      this.closeDropdowns();
      this.clearEpisodeAiring();
      this.watchDayCleanup?.(); this.watchDayCleanup = null;
      this.disposed = true;
      if (this.plugin.currentSubjectId === this.selectedId) this.plugin.currentSubjectId = null;
      this.sequence++;
      clearTimeout(this.refreshTimer);
      this.episodeMenu?.dispose();
      this.heatmap?.dispose?.();
      this.downloadPanel?.dispose();
      this.listObserver?.disconnect();
      if (this.fillFrame) this.el.ownerDocument.defaultView.cancelAnimationFrame(this.fillFrame);
      this.plugin.panels.delete(this);
    }
    clearEpisodeAiring() { this.airingCleanup?.(); this.airingCleanup = null; }
    // 封面缓存被清空或开关切换后，丢弃记住的地址，并让现有卡片与追番封面在下次渲染时重建。
    resetCovers() {
      this.coverSources?.clear();
      for (const row of this.el.querySelectorAll(".ml-subject-row")) delete row.dataset.signature;
      for (const node of this.el.querySelectorAll(".ml-cover")) delete node.dataset.coverUrl;
    }
    showMessage(text, error = false) {
      if (this.disposed) return;
      if (!text) return;
      if (this.plugin.notify) this.plugin.notify(text, error);
      else if (Notice) new Notice(text, error ? 8000 : 3500);
    }
    showError(error) {
      this.showMessage(error instanceof this.plugin.core.LibraryError ? error.message : "操作未完成，请刷新后重试。", true);
    }
    updateBusy() {
      if (this.disposed) return;
      for (const el of [...this.el.querySelectorAll("[data-write]"), ...(this.episodeMenu?.el?.querySelectorAll("[data-write]") || [])]) {
        el.disabled = this.pending || this.plugin.busy || el.dataset.unavailable === "true";
      }
    }
    async refresh(id, detail) {
      if (this.disposed) return;
      if (id && detail?.note) {
        const index = this.entries.findIndex(n => n.fm.bgm_id === id);
        if (index < 0) this.entries.push(detail.note);
        else this.entries[index] = detail.note;
        if (this.selectedId === id) {
          if (detail.snapshot) this.detail = detail;
          else if (this.detail) this.detail = { ...this.detail, note: detail.note, pendingState: detail.note.fm.sync_state };
          this.detailDirty = true;
        }
      } else if (!id) {
        this.entries = await this.plugin.notes();
        const note = this.entries.find(n => n.fm.bgm_id === this.selectedId);
        if (note && this.detail) {
          this.detail = { ...this.detail, note, pendingState: note.fm.sync_state };
          this.detailDirty = true;
        }
      }
      if (this.disposed) return;
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => this.renderRefreshed(), 120);
    }
    renderRefreshed() {
      if (this.disposed) return;
      if (this.pending) { this.refreshDeferred = true; return; }
      if (this.screen === "timeline") { this.renderTimeline(); return; }
      if (this.screen === "broadcast") { this.renderBroadcast(); return; }
      if (this.selectedId) {
        if (this.detailDirty && this.detail) {
          this.detailDirty = false;
          this.renderDetail();
          this.restoreFocus();
        }
      } else if (this.list && this.screen === "library") {
        this.renderWatching();
        this.renderTypeOptions();
        this.renderStatusFilters();
        this.renderRows();
        this.updateBusy();
        this.restoreFocus();
      }
    }
    filterLabel(state) {
      if (!this.typeFilter || typeof state !== "number") return STATUS_LABELS[state] || state;
      return this.plugin.core.statusLabel(this.plugin.core.MEDIA_TYPES[this.typeFilter].statuses[state - 1]);
    }
    renderViewTabs() {
      const current = this.selectedId ? (this.detailOrigin === "timeline" ? "timeline" : "library")
        : this.screen === "broadcast" ? "library" : this.screen;
      for (const tab of this.viewTabs.querySelectorAll("[data-screen]")) {
        const active = tab.dataset.screen === current;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-pressed", String(active));
      }
    }
    setScreen(screen) {
      this.closeDropdowns();
      this.clearEpisodeAiring();
      this.episodeMenu?.close();
      if (this.plugin.currentSubjectId === this.selectedId) this.plugin.currentSubjectId = null;
      this.sequence++; this.selectedId = null; this.detail = null; this.screen = screen;
      if (screen !== "library") this.listScroll = 0;
      this.pendingFocus = null;
      this.layout.hidden = screen !== "library";
      this.reviewEl.hidden = screen !== "timeline";
      this.broadcastEl.hidden = screen !== "broadcast";
      this.downloadEl.hidden = screen !== "downloads";
      this.renderViewTabs();
    }
    showDownloads() {
      if (this.disposed || !this.downloadPanel) return;
      this.setScreen("downloads"); this.downloadPanel.render();
    }
    showBroadcast() {
      if (this.disposed || !this.plugin.broadcastUi) return;
      this.setScreen("broadcast"); this.renderBroadcast();
      this.plugin.refreshBroadcast();
    }
    renderBroadcast() {
      this.plugin.broadcastUi?.render(this, { button, cover });
      if (this.screen === "library" && !this.selectedId) this.renderWatching();
    }
    selectBroadcast(id) { this.select(id, "broadcast"); }
    showTimeline() {
      if (this.disposed || (!this.plugin.historyUi && !this.heatmap)) return;
      this.setScreen("timeline");
      this.heatmap?.render(); this.renderTimeline();
      if (this.plugin.historyUi) this.plugin.refreshHistory();
    }
    showActivity() { this.showTimeline(); }
    renderTimeline() { if (this.screen === "timeline") this.plugin.historyUi?.renderTimeline(this, { button, cover }); }
    refreshHistoryView() {
      if (this.disposed) return;
      if (this.screen === "timeline") this.renderTimeline();
      else if (this.selectedId && this.subjectTab === "activity" && !this.historyView?.editing) this.renderDetail();
    }
    selectHistory(id, eventId, record, { deleted = false, localOnly = false } = {}) {
      this.subjectTab = "activity"; this.historyView = { page: 0, deleted, editing: null }; this.historyTarget = eventId;
      const fm = { bgm_id: id, title: record.title, cover: record.cover, subject_type: record.mediaType, status: "", score: 0 };
      this.historyNote = { fm };
      return this.select(id, "timeline", true, { localOnly });
    }
    showList(clearNotice = true) {
      if (this.disposed) return;
      const scroll = this.listScroll || 0;
      this.listScroll = 0;
      this.setScreen("library");
      this.layout.classList.remove("is-detail");
      if (clearNotice) this.showMessage("");
      this.closeDropdowns();
      this.content.empty();
      this.watchEl = this.content.createEl("section", { cls: "ml-watch-strip", attr: { "aria-label": "追番" } });
      const tools = this.content.createDiv({ cls: "ml-collection-controls" });
      this.statusEl = tools.createDiv({ cls: "ml-status-filters", attr: { role: "group", "aria-label": "收藏状态" } });
      const selects = tools.createDiv({ cls: "ml-collection-selects" });
      // 切换类型时只重画内容，不重建工具栏，避免正在聚焦的下拉被移除后焦点跑到 Obsidian 其他区域。
      this.typeSelect = dropdown(selects, { cls: "ml-type-select", name: "类型", label: "媒体类型", keymap: this.plugin.app?.keymap, onChange: value => {
        this.typeFilter = Number(value); this.filter = "全部"; this.tag = ""; this.query = "";
        if (this.searchInput) this.searchInput.value = "";
        this.renderTypeOptions(); this.renderStatusFilters(); this.resetRows();
      } });
      this.renderTypeOptions();
      this.tagSelect = dropdown(selects, { cls: "ml-tag-select", name: "标签", label: "按我的标签筛选", searchable: true, keymap: this.plugin.app?.keymap, onChange: value => this.selectTag(value) });
      this.sortSelect = dropdown(selects, { cls: "ml-sort-select", name: "排序", label: "收藏排序", keymap: this.plugin.app?.keymap, onChange: value => {
        this.sort = value; this.sortDirection = this.sort === "title" ? "asc" : "desc";
        this.updateSortDirection(); this.resetRows();
      } });
      this.sortSelect.set(Object.entries(D.SORTS).map(([value, text]) => ({ value, text })), this.sort);
      this.directionButton = button(selects, "", () => {
        this.sortDirection = this.sortDirection === "asc" ? "desc" : "asc";
        this.updateSortDirection(); this.resetRows();
      }, "ml-sort-direction");
      this.updateSortDirection();
      const searchWrap = tools.createDiv({ cls: "ml-search-wrap" });
      icon(searchWrap, "search");
      const search = this.searchInput = searchWrap.createEl("input", { cls: "ml-search", attr: { type: "search", placeholder: "搜索", "aria-label": "搜索标题或原名" } });
      search.value = this.query;
      search.addEventListener("input", () => { this.query = search.value; this.resetRows(); });
      this.resultsCount = tools.createSpan({ cls: "ml-results-count", attr: { role: "status", "aria-live": "polite" } });
      this.list = this.content.createDiv({ cls: "ml-subject-list" });
      this.listEnd = this.content.createDiv({ cls: "ml-list-end" });
      button(this.listEnd, "加载更多", () => this.loadMore(), "ml-load-more");
      this.listObserver?.disconnect();
      const IntersectionObserver = this.el.ownerDocument.defaultView.IntersectionObserver;
      if (IntersectionObserver) {
        this.listObserver = new IntersectionObserver(items => { if (items.some(item => item.isIntersecting)) this.loadMore(); },
          { root: this.content, rootMargin: "0px 0px 400px 0px" });
        this.listObserver.observe(this.listEnd);
      }
      this.renderWatching();
      this.renderStatusFilters();
      this.renderRows();
      this.content.scrollTop = scroll;
      this.updateBusy();
    }
    renderTypeOptions() {
      if (!this.typeSelect) return;
      this.typeSelect.set([0, 2, 1, 3, 4, 6].map(id => ({ value: String(id), text: id ? this.plugin.core.MEDIA_TYPES[id].label : "全部",
        count: this.entries.filter(n => !id || this.plugin.core.mediaInfo(n.fm).id === id).length })), String(this.typeFilter));
    }
    renderStatusFilters() {
      if (!this.statusEl) return;
      this.statusEl.empty();
      const entries = this.entries.filter(n => !this.typeFilter || this.plugin.core.mediaInfo(n.fm).id === this.typeFilter);
      for (const state of ["全部", 3, 1, 2, 4, 5]) {
        const count = state === "全部" ? entries.length : entries.filter(n => this.plugin.core.TYPES[n.fm.status] === state).length;
        const item = button(this.statusEl, "", () => {
          this.filter = state; this.tag = ""; this.limit = PAGE; this.showList();
          this.statusEl.querySelector(`[data-status="${state}"]`)?.focus({ preventScroll: true });
        }, `ml-filter${this.filter === state ? " is-active" : ""}`);
        item.dataset.status = String(state);
        item.createSpan({ text: this.filterLabel(state) });
        item.createSpan({ text: String(count), cls: "ml-count" });
        item.setAttribute("aria-pressed", String(this.filter === state));
      }
    }
    renderWatching() {
      const el = this.watchEl;
      if (!el) return;
      // 追番卡片每次重画，但封面节点按地址复用，避免同步刷新时闪烁。
      const covers = new Map();
      for (const node of el.querySelectorAll(".ml-watch-card > .ml-cover")) {
        const id = node.parentElement.dataset.subjectId;
        if (node.dataset.coverUrl && node.querySelector("img")) covers.set(`${id}:${node.dataset.coverUrl}`, node);
      }
      el.empty();
      const C = this.plugin.core;
      const rows = this.entries.filter(({ fm }) => C.TYPES[fm.status] === 3 && C.mediaInfo(fm).progress === "episodes");
      el.hidden = !rows.length;
      const now = Date.now(), today = new Date(now + 8 * 3600000).getUTCDay() || 7;
      this.watchDay = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
      if (!rows.length) return;
      this.watchDayCleanup ||= this.watchDayChanges();
      const schedule = new Map();
      for (const item of this.plugin.broadcast?.data?.calendar || []) if (!schedule.has(item.id)) schedule.set(item.id, item.weekday);
      const sorted = D.sortWatching(rows, { schedule, now });
      const heading = el.createDiv({ cls: "ml-watch-heading" });
      heading.createEl("h2", { text: "追番" });
      heading.createSpan({ text: String(rows.length), cls: "ml-count" });
      if (this.plugin.broadcastUi) button(heading, "放送表", () => this.showBroadcast(), "ml-text-button ml-watch-schedule");
      const track = el.createDiv({ cls: "ml-watch-track" });
      for (const { fm } of sorted) {
        const title = fm.title || String(fm.bgm_id), media = C.mediaInfo(fm);
        const watched = Number.isFinite(Number(fm.watched_episodes)) ? Number(fm.watched_episodes)
          : Array.isArray(fm.watched_episode_ids) ? fm.watched_episode_ids.length : 0;
        const total = Number(fm.episodes_total) || 0;
        const card = track.createDiv({ cls: `ml-watch-card${this.savingId === fm.bgm_id ? " is-saving" : ""}` });
        card.dataset.subjectId = String(fm.bgm_id);
        card.addEventListener("click", event => { if (!event.target.closest("button, a")) this.select(fm.bgm_id); });
        let coverUrl = "";
        try { coverUrl = new URL(fm.cover || "").href; } catch {}
        const kept = covers.get(`${fm.bgm_id}:${coverUrl}`);
        if (kept) {
          card.append(kept);
          const initial = Array.from(String(fm.title || fm.original_title || "").trim())[0] || "";
          const fallback = kept.querySelector(".ml-cover-fallback");
          if (fallback) fallback.textContent = initial;
          kept.querySelector("img")?.setAttribute("alt", `${fm.title || "条目"}封面`);
        } else cover(card, fm, this);
        const body = card.createDiv({ cls: "ml-watch-body" });
        const head = body.createDiv({ cls: "ml-watch-head" });
        button(head, title, () => this.select(fm.bgm_id), "ml-watch-title").title = title;
        const fresh = D.hasNewEpisodes(fm), unwatched = fresh ? D.newEpisodeCount(fm) : 0;
        if (fresh) {
          head.createSpan({ text: "新", cls: "ml-watch-new", attr: { title: `${unwatched} 集已到首播日还没看`, "aria-hidden": "true" } });
          head.createSpan({ text: `，有 ${unwatched} 集新集`, cls: "ml-sr" });
        }
        const progress = { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(total || watched || 1), "aria-valuenow": String(watched), "aria-label": `已看 ${watched} / ${total || "?"}` };
        // 30 集以内按集显示刻度：看过、已到首播日未看、尚未首播；按数量排列，不对应具体章节顺序。
        if (total > 0 && total <= 30) {
          const ticks = body.createDiv({ cls: "ml-watch-ticks", attr: progress });
          const seen = Math.min(watched, total), aired = Math.min(total, seen + unwatched);
          for (let i = 0; i < total; i++) ticks.createSpan({ cls: `ml-watch-tick${i < seen ? " is-watched" : i < aired ? " is-aired" : ""}` });
        } else {
          const bar = body.createDiv({ cls: "ml-watch-progress", attr: progress });
          bar.createDiv({ cls: "ml-watch-progress-fill" }).style.width = `${total ? Math.min(100, watched / total * 100) : 0}%`;
        }
        const meta = body.createDiv({ cls: "ml-watch-meta" });
        meta.createSpan({ text: `${watched} / ${total || "?"}`, cls: "ml-watch-count" });
        const weekday = schedule.get(fm.bgm_id);
        if (weekday) meta.createSpan({ text: weekday === today ? "今天更新" : WEEKDAYS[weekday - 1], cls: `ml-watch-air${weekday === today ? " is-today" : ""}` });
        const next = button(card, "+1", () => this.advance(fm.bgm_id), "ml-watch-next");
        next.dataset.write = "true";
        next.dataset.unavailable = String(total > 0 && watched >= total);
        next.setAttribute("aria-label", `${title}：下一${media.id === 3 ? "曲" : "话"}标记为${media.done}`);
        if (this.plugin.playback?.binding(fm.bgm_id)) PlaybackUi.hydrateCard(this, card, fm, { button });
      }
      this.updateBusy();
    }
    // 跨日或回到窗口时只按本地数据重排追番栏，不请求网络。
    watchDayChanges() {
      const doc = this.el.ownerDocument, win = doc.defaultView;
      let timer;
      const check = () => {
        clearTimeout(timer);
        if (this.disposed) return;
        const now = Date.now();
        if (this.watchDay && new Date(now + 8 * 3600000).toISOString().slice(0, 10) !== this.watchDay &&
          this.screen === "library" && !this.selectedId && this.list) this.renderRefreshed();
        timer = setTimeout(check, Airing.midnightDelay(now)); timer?.unref?.();
      };
      doc.addEventListener("visibilitychange", check); win.addEventListener("focus", check);
      timer = setTimeout(check, Airing.midnightDelay(Date.now())); timer?.unref?.();
      return () => { clearTimeout(timer); doc.removeEventListener("visibilitychange", check); win.removeEventListener("focus", check); };
    }
    async markPlayed(id, target) {
      await this.advance(id, target);
    }
    async advance(id, target = null) {
      if (this.pending || this.plugin.busy) return;
      const card = this.watchEl?.querySelector(`[data-subject-id="${id}"]`);
      if (card?.contains(this.el.ownerDocument.activeElement)) this.pendingFocus = `.ml-watch-card[data-subject-id="${id}"] ${target ? ".ml-watch-title" : ".ml-watch-next"}`;
      this.pending = true; this.updateBusy();
      card?.classList.add("is-saving"); this.savingId = id;
      try {
        if (target) {
          await this.plugin.applyBangumiAction(id, { kind: "episode", id: target.episodeId, value: 2 }, target.expected);
          await this.plugin.playback?.clearPlayed(id);
          return;
        }
        const detail = await this.plugin.loadSubjectDetail(id);
        const main = (detail.episodes || []).filter(row => row.episode.type === 0).sort((a, b) => a.episode.sort - b.episode.sort);
        const last = main.reduce((value, row) => row.type === 2 ? row.episode.sort : value, -Infinity);
        const next = main.find(row => row.type !== 2 && row.episode.sort > last);
        if (!next) throw new this.plugin.core.LibraryError("已经看到最后一话");
        if (this.disposed) return;
        await this.plugin.applyBangumiAction(id, { kind: "episode", id: next.episode.id, value: 2 }, next.type);
      } catch (e) { this.pendingFocus = null; this.showError(e); }
      finally {
        this.pending = false; this.savingId = null;
        card?.classList.remove("is-saving");
        this.watchEl?.querySelector(`[data-subject-id="${id}"]`)?.classList.remove("is-saving");
        this.updateBusy();
        this.flushDeferredRefresh();
      }
    }
    flushDeferredRefresh() {
      if (!this.refreshDeferred || this.disposed) return;
      this.refreshDeferred = false;
      this.renderRefreshed();
    }
    restoreFocus() {
      if (this.disposed) { this.pendingFocus = null; return; }
      const selector = this.pendingFocus;
      this.pendingFocus = null;
      const doc = this.el.ownerDocument;
      if (!selector || (doc.activeElement && doc.activeElement !== doc.body && doc.activeElement.isConnected)) return;
      let target = this.el.querySelector(selector);
      if (target?.disabled) target = target.closest(".ml-watch-card")?.querySelector(".ml-watch-title") || this.el.querySelector(".ml-episode-tab.is-active");
      if (!target && selector.startsWith(".ml-watch-card")) target = this.watchEl?.querySelector(".ml-watch-title");
      target?.focus({ preventScroll: true });
    }
    updateSortDirection() {
      const asc = this.sortDirection === "asc";
      const label = this.sort === "title" ? asc ? "名称升序" : "名称降序" : this.sort === "score" ? asc ? "低分在前" : "高分在前" : asc ? "较早在前" : "最近在前";
      this.directionButton.textContent = asc ? "↑" : "↓";
      this.directionButton.title = label; this.directionButton.setAttribute("aria-label", `${label}，点击切换顺序`);
    }
    selectTag(tag) {
      this.tag = tag; this.resetRows();
      this.tagSelect.focus();
    }
    resetRows() {
      this.limit = PAGE; this.renderRows();
      if (!this.list) return;
      const toolbar = this.content.querySelector(".ml-collection-controls")?.getBoundingClientRect().height || 0;
      const offset = this.list.getBoundingClientRect().top - this.content.getBoundingClientRect().top - toolbar;
      if (offset < 0) this.content.scrollTop += offset;
    }
    renderRows() {
      if (this.disposed || !this.list || this.screen !== "library" || this.selectedId) return;
      // 卡片内容没变就复用原节点，同步期间频繁刷新时封面不重建、不闪烁。
      const reusable = new Map([...this.list.querySelectorAll(":scope > .ml-subject-row")].map(row => [row.dataset.subjectId, row]));
      this.list.empty();
      const query = this.query.trim().toLocaleLowerCase();
      const result = D.queryEntries(this.entries, { type: this.typeFilter, status: this.filter, query, tag: this.tag, sort: this.sort, direction: this.sortDirection });
      const tagOptions = [{ value: "", text: "全部" }, ...result.tags.map(([tag, count]) => ({ value: tag, text: tag, count }))];
      if (this.tag && !result.tags.some(([tag]) => tag === this.tag)) tagOptions.push({ value: this.tag, text: this.tag, count: 0 });
      this.tagSelect.set(tagOptions, this.tag);
      this.rows = result.rows;
      this.limit = Math.max(PAGE, Math.min(this.limit || PAGE, this.rows.length));
      this.resultsCount.textContent = `${this.rows.length} 部`;
      if (!this.rows.length) {
        this.list.createDiv({ cls: "ml-empty" }).createEl("h3", { text: query || this.tag ? "没有符合条件的收藏" : "这里还没有收藏" });
        this.listEnd.hidden = true;
        return;
      }
      for (const note of this.rows.slice(0, this.limit)) this.renderCard(note, reusable);
      this.listEnd.hidden = this.limit >= this.rows.length;
      this.scheduleFill();
    }
    scheduleFill() {
      const view = this.el.ownerDocument.defaultView;
      if (!view.IntersectionObserver || this.fillFrame) return;
      this.fillFrame = view.requestAnimationFrame(() => {
        this.fillFrame = null;
        if (this.disposed || this.listEnd?.hidden || !this.listEnd?.isConnected || this.layout.hidden) return;
        const viewport = this.content.getBoundingClientRect();
        if (viewport.height && this.listEnd.getBoundingClientRect().top < viewport.bottom + 400) this.loadMore();
      });
    }
    loadMore() {
      if (this.disposed || !this.rows || this.screen !== "library" || this.selectedId || this.limit >= this.rows.length) return;
      const start = this.limit;
      this.limit = Math.min(this.rows.length, this.limit + PAGE);
      for (const note of this.rows.slice(start, this.limit)) this.renderCard(note);
      this.listEnd.hidden = this.limit >= this.rows.length;
      this.scheduleFill();
    }
    renderCard(note, reusable = null) {
      const fm = note.fm, C = this.plugin.core, state = C.TYPES[fm.status];
      const signature = JSON.stringify([fm.title, fm.original_title, fm.status, fm.score, fm.sync_state, fm.cover]);
      const previous = reusable?.get(String(fm.bgm_id));
      const coverEl = previous?.querySelector(".ml-cover");
      const coverMissing = coverEl?.dataset.coverUrl && !coverEl.classList.contains("is-loading") && !coverEl.querySelector("img");
      if (previous && previous.dataset.signature === signature && !coverMissing) { this.list.append(previous); return; }
      const title = fm.title || String(fm.bgm_id), status = C.statusLabel(fm.status);
      const row = this.list.createEl("article", { cls: `ml-subject-row${state ? ` ml-state-${state}` : ""}` });
      row.dataset.subjectId = String(fm.bgm_id);
      row.dataset.signature = signature;
      row.addEventListener("click", event => { if (!event.target.closest("button, a")) this.select(fm.bgm_id); });
      const poster = row.createDiv({ cls: "ml-card-poster" });
      cover(poster, fm, this);
      if (fm.score) poster.createSpan({ text: `★ ${fm.score}`, cls: "ml-card-score" });
      if (fm.sync_state && fm.sync_state !== "已同步") poster.createSpan({ cls: "ml-card-sync", attr: { title: fm.sync_state, "aria-label": fm.sync_state } });
      const name = button(row, title, () => this.select(fm.bgm_id), "ml-subject-title");
      name.title = [title, status, fm.score ? `★ ${fm.score}` : ""].filter(Boolean).join(" · ");
      name.setAttribute("aria-label", `${title}，${status}${fm.score ? `，评分 ${fm.score}` : ""}`);
    }
    async select(id, origin, history = false, { localOnly = false } = {}) {
      if (this.screen === "library" && !this.selectedId && this.content) this.listScroll = this.content.scrollTop;
      const entering = this.selectedId !== id;
      if (entering) this.pendingFocus = null;
      this.episodeMenu?.close();
      this.localHistoryOnly = history && localOnly;
      if (this.selectedId !== id) {
        this.episodeGroup = 0; this.infoExpanded = false; this.commentExpanded = false;
        if (!history) { this.subjectTab = "progress"; this.historyView = null; this.historyNote = null; }
      }
      this.detailOrigin = origin || (this.selectedId ? this.detailOrigin : "library");
      this.closeDropdowns();
      const generation = ++this.sequence;
      this.selectedId = id;
      this.plugin.currentSubjectId = id;
      this.screen = "library"; this.layout.hidden = false;
      this.reviewEl.hidden = this.broadcastEl.hidden = this.downloadEl.hidden = true;
      this.renderViewTabs();
      this.detail = null; this.detailError = null; this.detailAt = "";
      if (entering) { this.info = null; this.summaryExpanded = false; this.localFiles = null; }
      this.infoState = "loading";
      this.bookDraft = {};
      this.showMessage("");
      this.layout.classList.add("is-detail");
      const note = this.entries.find(n => n.fm.bgm_id === id);
      this.renderDetail(note);
      if (entering) this.content.scrollTop = 0;
      if (this.subjectTab === "activity" && !localOnly) this.plugin.refreshHistory();
      if (history && (!note || localOnly)) { this.infoState = "none"; this.renderAside(); return; }
      this.loadInfo(id, generation, !entering).catch(e => { if (!this.stale(id, generation)) this.showError(e); });
      await this.loadProgress(id, generation);
    }
    stale(id, generation) { return this.disposed || this.sequence !== generation || this.selectedId !== id; }
    errorText(error) { return error instanceof this.plugin.core.LibraryError ? error.message : "请稍后重试"; }
    async loadProgress(id, generation) {
      let detail;
      try { detail = await this.plugin.loadSubjectDetail(id); }
      catch (e) {
        if (this.stale(id, generation)) return;
        this.detailError = e;
        this.showError(e);
        this.renderDetail();
        return;
      }
      if (this.stale(id, generation)) return;
      this.detail = detail; this.detailError = null;
      this.detailAt = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
      try { this.renderDetail(); } catch (e) { this.showError(e); }
    }
    retryProgress() {
      if (!this.selectedId || this.detail) return;
      this.detailError = null; this.renderDetail();
      return this.loadProgress(this.selectedId, this.sequence);
    }
    // 公开资料与进度各自加载：先显示缓存，缓存过期或缺失时再请求，失败只影响资料区。
    async loadInfo(id, generation, force = false) {
      if (!this.plugin.loadSubjectInfo) { this.infoState = "none"; this.renderAside(); return; }
      let cached = null;
      try { cached = await this.plugin.subjectInfoCached(id); } catch {}
      if (this.stale(id, generation)) return;
      if (cached) this.info = cached;
      if (!force && cached && this.plugin.subjectInfo?.fresh(cached)) { this.infoState = "ready"; this.renderAside(); return; }
      this.infoState = cached ? "refreshing" : "loading"; this.renderAside();
      try {
        const item = await this.plugin.loadSubjectInfo(id);
        if (this.stale(id, generation)) return;
        this.info = item; this.infoState = "ready";
      } catch {
        if (this.stale(id, generation)) return;
        this.infoState = cached ? "stale" : "error";
      }
      this.renderAside();
    }
    retryInfo() {
      const id = this.selectedId, generation = this.sequence;
      if (id) this.loadInfo(id, generation, true).catch(e => { if (!this.stale(id, generation)) this.showError(e); });
    }
    renderAside() {
      if (!this.disposed && this.asideEl?.isConnected && this.asideNote?.fm.bgm_id === this.selectedId) this.fillAside(this.asideEl);
    }
    fillAside(aside) {
      aside.empty();
      const fm = this.asideNote.fm, C = this.plugin.core, meta = C.mediaInfo(fm), info = this.info, state = this.infoState;
      const section = (title, cls) => {
        const el = aside.createEl("section", { cls: `ml-aside-section ${cls}` });
        el.createEl("h2", { text: title, cls: "ml-aside-title" });
        return el;
      };
      const intro = section("简介", "ml-detail-summary");
      const text = info?.summary || this.detail?.collection?.subject?.short_summary || "";
      if (text) {
        const collapsible = text.length > 160 || text.includes("\n");
        const p = intro.createDiv({ text, cls: `ml-summary-text${collapsible ? " is-collapsible" : ""}${this.summaryExpanded ? " is-expanded" : ""}` });
        if (collapsible) {
          const toggle = button(intro, this.summaryExpanded ? "收起" : "展开", () => {
            this.summaryExpanded = !this.summaryExpanded;
            p.classList.toggle("is-expanded", this.summaryExpanded);
            toggle.textContent = this.summaryExpanded ? "收起" : "展开";
            toggle.setAttribute("aria-expanded", String(this.summaryExpanded));
          }, "ml-comment-toggle ml-summary-toggle");
          toggle.setAttribute("aria-expanded", String(this.summaryExpanded));
        }
      } else intro.createEl("p", { text: state === "loading" ? "正在读取简介…" : "暂无简介", cls: "ml-muted" });

      const facts = section("资料", "ml-detail-facts");
      const dl = facts.createEl("dl", { cls: "ml-infobox" });
      const fields = [["类型", meta.label], ["发行 / 放送", fm.air_date || "未定"]];
      if (meta.progress !== "status") fields.push([meta.id === 3 ? "曲目数" : "话数", fm.episodes_total || "未定"]);
      if (meta.id === 1) fields.push(["卷数", fm.volumes_total || "未定"]);
      if (info?.score) fields.push(["Bangumi 评分", `${info.score.toFixed(1)}${info.votes ? ` · ${info.votes} 人` : ""}`]);
      if (info?.rank) fields.push(["排名", `#${info.rank}`]);
      for (const pair of info?.infobox || []) fields.push(pair);
      for (const [label, value] of fields) {
        const pair = dl.createDiv(); pair.createEl("dt", { text: label }); pair.createEl("dd", { text: String(value) });
      }
      const status = { loading: "正在读取更多资料…", refreshing: "正在更新资料…", error: "资料读取失败", stale: "资料更新失败，显示的是缓存" }[state];
      if (status) {
        const line = facts.createDiv({ cls: `ml-info-state${["error", "stale"].includes(state) ? " ml-region-error" : " ml-muted"}` });
        line.createSpan({ text: status });
        if (["error", "stale"].includes(state)) button(line, "重试", () => this.retryInfo(), "ml-text-button ml-retry-info");
      }
      facts.createEl("a", { text: "前往 Bangumi 条目 ↗", cls: "ml-external", attr: { href: `https://bgm.tv/subject/${fm.bgm_id}`, target: "_blank", rel: "noopener noreferrer" } });

      const tags = section("标签", "ml-detail-labels");
      if (info?.tags?.length) {
        const list = tags.createDiv({ cls: "ml-public-tags" });
        for (const tag of info.tags) list.createSpan({ text: tag, cls: "ml-public-tag", attr: { title: tag } });
      }
      tags.createEl("h3", { text: "我的标签与吐槽", cls: "ml-aside-subtitle" });
      if (!D.tags(fm).length && !fm.bangumi_comment) { tags.createEl("p", { text: "还没有标签或吐槽", cls: "ml-muted" }); return; }
      const record = tags.createDiv({ cls: "ml-personal-record", attr: { "aria-label": "我的标签与吐槽" } });
      if (D.tags(fm).length) {
        const personalTags = record.createDiv({ cls: "ml-detail-tags" });
        for (const tag of D.tags(fm)) personalTags.createSpan({ text: tag, cls: "ml-personal-tag", attr: { title: tag } });
      }
      if (fm.bangumi_comment) {
        const row = record.createDiv({ cls: "ml-comment-row" });
        row.createSpan({ text: "我的吐槽", cls: "ml-comment-label" });
        const collapsible = fm.bangumi_comment.length > 140 || fm.bangumi_comment.includes("\n");
        const comment = row.createDiv({ text: fm.bangumi_comment, cls: `ml-detail-comment${collapsible ? " is-collapsible" : ""}${this.commentExpanded ? " is-expanded" : ""}` });
        if (collapsible) {
          const toggle = button(row, this.commentExpanded ? "收起" : "展开", () => {
            this.commentExpanded = !this.commentExpanded;
            comment.classList.toggle("is-expanded", this.commentExpanded);
            toggle.textContent = this.commentExpanded ? "收起" : "展开";
            toggle.setAttribute("aria-expanded", String(this.commentExpanded));
          }, "ml-comment-toggle");
          toggle.setAttribute("aria-expanded", String(this.commentExpanded));
        }
      }
    }
    // 下一集入口：章节就绪后显示；本地文件扫描完成后再补上播放按钮。
    renderNext(slot, d, meta, fm, historical) {
      this.nextTarget = null;
      if (meta.id !== 2 || historical || this.detailError) { slot.remove(); return; }
      if (!d) {
        slot.createSpan({ text: "下一集", cls: "ml-next-label" });
        slot.createSpan({ text: "正在读取章节…", cls: "ml-muted" });
        return;
      }
      const main = (d.episodes || []).filter(row => row.episode.type === 0).sort((a, b) => a.episode.sort - b.episode.sort);
      const last = main.reduce((value, row) => row.type === 2 ? row.episode.sort : value, -Infinity);
      const next = main.find(row => row.type !== 2 && row.episode.sort > last);
      if (!next) { slot.remove(); return; }
      const ep = next.episode, info = slot.createDiv({ cls: "ml-next-info" });
      info.createSpan({ text: "下一集", cls: "ml-next-label" });
      const name = ep.name_cn || ep.name;
      info.createEl("strong", { text: `第 ${ep.sort} 话${name ? ` · ${name}` : ""}`, cls: "ml-next-title" });
      const local = info.createSpan({ cls: "ml-next-local ml-muted" });
      const actions = slot.createDiv({ cls: "ml-next-actions" });
      const play = button(actions, `▶ 播放第 ${ep.sort} 话`, () => PlaybackUi.playEpisode(this, fm, ep.id), "mod-cta ml-next-play");
      play.hidden = true;
      const done = button(actions, `标为${meta.done}`, event => { if (event.detail <= 1) this.apply({ kind: "episode", id: ep.id, value: 2 }, next.type); }, "ml-next-done");
      done.dataset.write = "true";
      this.nextTarget = { slot, id: ep.id, local, play };
      this.updateNextLocal();
    }
    updateNextLocal() {
      const target = this.nextTarget;
      if (!target?.slot.isConnected) return;
      const has = !!this.localFiles?.has(target.id);
      target.play.hidden = !has;
      target.local.setText(has ? "● 本地已就绪" : this.localFiles ? "本地没有这一集" : "");
      target.local.classList.toggle("is-ready", has);
    }
    renderDetail(cachedNote) {
      this.clearEpisodeAiring();
      if (this.disposed) return;
      this.episodeMenu?.close();
      const note = this.detail?.note || cachedNote || this.entries.find(n => n.fm.bgm_id === this.selectedId) || (this.historyNote?.fm.bgm_id === this.selectedId ? this.historyNote : null);
      if (!note) return;
      const fm = note.fm, d = this.detail, C = this.plugin.core, meta = C.mediaInfo(fm);
      const episodeLabels = { 0: `未${meta.verb}`, 1: `想${meta.verb}`, 2: meta.done, 3: "抛弃" };
      this.content.empty();
      const breadcrumb = this.content.createDiv({ cls: "ml-breadcrumb" });
      button(breadcrumb, this.detailOrigin === "timeline" ? "‹ 回顾" : this.detailOrigin === "broadcast" ? "‹ 每日放送" : "‹ 收藏", () => this.detailOrigin === "timeline" ? this.showTimeline() : this.detailOrigin === "broadcast" ? this.showBroadcast() : this.showList(), "ml-text-button");
      const refresh = button(breadcrumb, "", () => this.select(this.selectedId), "ml-detail-refresh");
      refresh.setAttribute("aria-label", "刷新这个条目"); refresh.title = "刷新这个条目"; icon(refresh, "refresh-cw");
      refresh.dataset.write = "true";
      refresh.disabled = this.pending;
      const sync = breadcrumb.createSpan({ cls: "ml-detail-sync" });
      sync.setText(this.detailError ? "更新失败，显示的是缓存" : d ? (this.detailAt ? `已更新 ${this.detailAt}` : "") : "正在更新…");
      breadcrumb.insertBefore(sync, refresh);
      const historical = !this.entries.some(n => n.fm.bgm_id === this.selectedId);
      const grid = this.content.createDiv({ cls: "ml-detail" });
      const hero = grid.createEl("section", { cls: "ml-detail-overview", attr: { "aria-label": "作品概览" } });
      const side = hero.createDiv({ cls: "ml-detail-cover" });
      cover(side, fm, this, true);
      const overview = hero.createDiv({ cls: "ml-overview-info" });
      const heading = overview.createDiv({ cls: "ml-detail-heading" });
      heading.createEl("h1", { text: fm.title || "媒体条目" });
      if (fm.original_title && fm.original_title !== fm.title) heading.createSpan({ text: fm.original_title, cls: "ml-original-title" });
      const metadata = overview.createDiv({ cls: "ml-overview-meta" });
      const summary = [meta.label, fm.air_date || "发行日期未定"];
      if (meta.progress !== "status") summary.push(`全 ${fm.episodes_total || "?"} ${meta.id === 3 ? "曲" : "话"}`);
      if (D.collectionDate(fm)) summary.push(`收藏于 ${D.collectionDate(fm)}`);
      metadata.createSpan({ text: summary.join(" · ") });
      if (fm.bangumi_private) metadata.createSpan({ text: "仅自己可见", cls: "ml-private-tag" });
      const personal = overview.createDiv({ cls: "ml-personal", attr: { "aria-label": "收藏状态" } });
      const controls = personal.createDiv({ cls: "ml-collection-buttons", attr: { role: "group", "aria-label": "收藏状态" } });
      const current = d?.snapshot.status || fm.status;
      for (const status of [meta.statuses[0], meta.statuses[2], meta.statuses[1], meta.statuses[3], meta.statuses[4]]) {
        const control = button(controls, C.statusLabel(status), () => this.apply({ kind: "status", value: status }, current),
          `ml-collection-button${current === status ? " is-current" : ""}`);
        control.dataset.write = "true";
        control.dataset.unavailable = String(!d);
        control.setAttribute("aria-pressed", String(current === status));
      }
      if (!d && !historical && !this.detailError) personal.createSpan({ text: "同步中，暂不能修改", cls: "ml-muted ml-sync-hint" });
      const pendingState = d?.pendingState || fm.sync_state;
      if (pendingState && pendingState !== "已同步") {
        personal.createSpan({ text: pendingState, cls: "ml-pending-note" });
      }
      if (pendingState === "冲突") button(personal, "解决同步冲突", () => this.plugin.run(() => this.plugin.resolveConflict(fm.bgm_id)), "ml-side-link");

      const body = grid.createDiv({ cls: "ml-detail-body" });
      const column = body.createDiv({ cls: "ml-detail-column" });
      const aside = body.createEl("aside", { cls: "ml-detail-aside", attr: { "aria-label": "作品资料" } });
      this.asideEl = aside; this.asideNote = note;
      this.fillAside(aside);
      this.renderNext(column.createEl("section", { cls: "ml-next-card", attr: { "aria-label": "继续观看" } }), d, meta, fm, historical);
      let main = column.createDiv({ cls: "ml-detail-main" });
      const tabs = main.createDiv({ cls: "ml-subject-tabs" });
      const progressTitle = meta.progress === "book" ? "阅读进度" : meta.progress === "status" ? "游玩状态" : meta.id === 3 ? "曲目进度" : "章节进度";
      if (this.plugin.historyUi) {
        tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "条目内容");
        const contentId = `${this.uid}-subject-content`;
        for (const [name, title] of [["progress", progressTitle], ["activity", "活动时间线"]]) {
          const tab = button(tabs, title, () => {
            this.subjectTab = name; this.historyView && (this.historyView.editing = null); this.renderDetail();
            this.content.querySelector(`[data-subject-tab="${name}"]`)?.focus({ preventScroll: true });
            if (name === "activity") this.plugin.refreshHistory();
            else if (this.localHistoryOnly && this.entries.some(n => n.fm.bgm_id === this.selectedId)) this.select(this.selectedId);
          }, `ml-subject-tab${this.subjectTab === name ? " is-active" : ""}`);
          tab.dataset.subjectTab = name; tab.id = `${this.uid}-subject-${name}`;
          tab.setAttribute("role", "tab"); tab.setAttribute("aria-selected", String(this.subjectTab === name)); tab.setAttribute("aria-controls", contentId);
          tab.tabIndex = this.subjectTab === name ? 0 : -1;
        }
        tabs.addEventListener("keydown", event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const name = event.key === "Home" ? "progress" : event.key === "End" ? "activity" : this.subjectTab === "progress" ? "activity" : "progress";
          tabs.querySelector(`[data-subject-tab="${name}"]`).click();
        });
        const region = main.createDiv({ attr: { id: contentId, role: "tabpanel", "aria-labelledby": `${this.uid}-subject-${this.subjectTab}` } });
        if (this.subjectTab === "activity") {
          this.plugin.historyUi.renderActivity(this, region, meta, { button });
          this.updateBusy(); return;
        }
        main = region;
      } else tabs.createEl("h2", { text: progressTitle });
      if (!d) {
        if (historical) main.createEl("p", { text: "该作品不在当前收藏中，可在活动时间线查看历史。", cls: "ml-muted" });
        else if (this.detailError) {
          const box = main.createDiv({ cls: "ml-region-error", attr: { role: "alert" } });
          box.createSpan({ text: `进度读取失败：${this.errorText(this.detailError)}` });
          button(box, "重试", () => this.retryProgress(), "ml-text-button ml-retry-progress");
        } else {
          main.createEl("p", { text: "正在读取 Bangumi 最新进度…", cls: "ml-loading" });
          const skeleton = main.createDiv({ cls: "ml-episode-skeleton", attr: { "aria-hidden": "true" } });
          for (let i = 0; i < Math.min(Number(fm.episodes_total) || 12, 24); i++) skeleton.createSpan();
        }
        this.updateBusy();
        return;
      }
      if (meta.progress === "book") {
        main.createEl("p", { text: C.progressText({ ...fm, ...d.snapshot }), cls: "ml-progress-summary" });
        for (const [field, label] of [["chapters_read", "已读话数"], ["volumes_read", "已读卷数"]]) {
          const section = main.createDiv({ cls: "ml-book-progress" });
          section.createEl("h3", { text: label, cls: "ml-section-title" });
          const form = section.createDiv({ cls: "ml-book-controls" });
          const input = form.createEl("input", { attr: { type: "number", min: "0", max: "4294967295", step: "1", "aria-label": label } });
          input.dataset.bookField = field;
          input.dataset.write = "true";
          input.value = this.bookDraft[field] ?? String(d.snapshot[field]);
          input.addEventListener("input", () => { this.bookDraft[field] = input.value; });
          const submit = delta => {
            const raw = input.value.trim(), value = Number(raw) + delta;
            if (!/^\d+$/.test(raw) || !C.validCount(value)) {
              this.showError(new C.LibraryError(`${label}必须是非负整数`)); return;
            }
            this.bookDraft[field] = String(value);
            this.apply({ kind: "book", field, value }, d.snapshot[field]);
          };
          for (const [text, delta] of [["−1", -1], ["+1", 1], ["保存", 0]]) {
            const control = button(form, text, () => submit(delta), "ml-book-action");
            control.dataset.write = "true";
            control.setAttribute("aria-label", `${label}${text}`);
          }
        }
        this.updateBusy();
        return;
      }
      if (meta.progress === "status") {
        main.createEl("h3", { text: C.statusLabel(d.snapshot.status), cls: "ml-progress-summary" });
        this.updateBusy();
        return;
      }
      const episodes = d.episodes || [];
      const total = Math.max(Number(fm.episodes_total) || 0, episodes.filter(row => row.episode.type === 0).length);
      const progress = tabs.createDiv({ cls: "ml-progress-summary" });
      const unit = meta.id === 3 ? "曲" : "话";
      progress.createEl("strong", { text: `已${meta.verb} ${d.collection.ep_status} ${unit}` });
      progress.createSpan({ text: ` / 共 ${total || "?"} ${unit}`, cls: "ml-muted" });
      const max = total || Math.max(episodes.length, 1), done = Math.min(d.collection.ep_status || 0, max);
      const bar = main.createDiv({ cls: "ml-progress-bar", attr: { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(max), "aria-valuenow": String(done), "aria-label": `已${meta.verb}进度` } });
      bar.createDiv({ cls: "ml-progress-fill" }).style.width = `${done / max * 100}%`;
      if (this.plugin.playback && meta.id === 2) PlaybackUi.renderLocal(this, main, d, { button });
      const groups = new Map();
      for (const row of episodes) {
        const type = row.episode.type;
        if (!groups.has(type)) groups.set(type, []);
        groups.get(type).push(row);
      }
      if (!groups.size) main.createEl("p", { text: "暂无章节", cls: "ml-muted" });
      if (!groups.has(this.episodeGroup)) this.episodeGroup = groups.has(0) ? 0 : [...groups.keys()].sort((a, b) => a - b)[0];
      const groupTabs = main.createDiv({ cls: "ml-episode-tabs", attr: { role: "tablist", "aria-label": "章节分组" } });
      const boardId = `${this.uid}-episodes`;
      const groupButtons = [];
      const renderGroup = (type, focus = false) => {
        this.clearEpisodeAiring();
        this.episodeMenu?.close(); this.episodeGroup = type; board.empty();
        const airingItems = [];
        for (const tab of groupButtons) {
          const active = Number(tab.dataset.episodeGroup) === type;
          tab.classList.toggle("is-active", active); tab.setAttribute("aria-selected", String(active));
          if (active) { board.setAttribute("aria-labelledby", tab.id); if (focus) tab.focus({ preventScroll: true }); }
        }
        for (const row of [...(groups.get(type) || [])].sort((a, b) => a.episode.sort - b.episode.sort || a.episode.id - b.episode.id)) {
          const ep = row.episode, label = meta.id === 3 ? `曲目 ${ep.sort}` : `${type === 0 ? "第" : GROUPS[type] || "章节"} ${ep.sort}${type === 0 ? " 话" : ""}`;
          const title = ep.name_cn || ep.name || label;
          const control = button(board, String(ep.sort), event => this.toggleEpisode(row, d, event),
            `ml-episode ml-episode-${row.type}`);
          control.dataset.write = "true";
          control.dataset.episodeId = String(ep.id);
          control.dataset.episodeLabel = label;
          airingItems.push({ control, date: ep.airdate, label: `${label} ${title}：${episodeLabels[row.type]}`,
            hint: row.type === 2 ? "按 Enter 打开章节菜单" : `按 Enter 标记${meta.done}，按 ↓ 打开章节菜单` });
          control.setAttribute("aria-pressed", String(row.type === 2));
          this.episodeMenu.attach(control, row, d, label);
        }
        PlaybackUi.markEpisodes(this, board);
        if (airingItems.length) this.airingCleanup = Airing.watch(airingItems, { doc: board.ownerDocument, noun: meta.id === 3 ? "发行" : "首播", current: () => !this.disposed && this.detail === d && !!this.selectedId && board.isConnected && this.content.contains(board) && !this.layout.hidden });
        this.updateBusy();
      };
      for (const [type, rows] of [...groups].sort((a, b) => a[0] - b[0])) {
        const tab = button(groupTabs, "", () => renderGroup(type), "ml-episode-tab");
        tab.createSpan({ text: meta.id === 3 && type === 0 ? "曲目" : GROUPS[type] || "其他章节" });
        tab.createSpan({ text: String(rows.length), cls: "ml-count" });
        tab.dataset.episodeGroup = String(type); tab.id = `${this.uid}-group-${type}`;
        tab.setAttribute("role", "tab"); tab.setAttribute("aria-controls", boardId); groupButtons.push(tab);
      }
      const board = main.createDiv({ cls: "ml-episode-board", attr: { id: boardId, role: "tabpanel" } });
      groupTabs.addEventListener("keydown", event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const index = groupButtons.indexOf(event.target);
        if (index < 0) return;
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? groupButtons.length - 1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + groupButtons.length) % groupButtons.length;
        renderGroup(Number(groupButtons[next].dataset.episodeGroup), true);
      });
      if (groups.size) renderGroup(this.episodeGroup);
      else { groupTabs.hidden = true; board.hidden = true; }
      const legendBox = main.createEl("details", { cls: "ml-episode-legend-box" });
      legendBox.createEl("summary", { text: "图例", cls: "ml-episode-legend-toggle" });
      const legend = legendBox.createDiv({ cls: "ml-episode-legend" });
      legend.createSpan({ text: `已到${meta.id === 3 ? "发行" : "首播"}日 · ${episodeLabels[0]}`, cls: "ml-legend-0" });
      legend.createSpan({ text: meta.id === 3 ? "未发行" : "未首播", cls: "ml-legend-upcoming" });
      for (const type of [1, 2, 3]) legend.createSpan({ text: episodeLabels[type], cls: `ml-legend-${type}` });
      legend.createSpan({ text: "日期未定", cls: "ml-legend-unknown" });
      this.updateBusy();
    }
    toggleEpisode(row, detail, event) {
      if (event?.ctrlKey) return;
      if (this.episodeMenu?.el) { this.episodeMenu.close(true); return; }
      if (event && this.episodeMenu && this.episodeMenu.swallowClick === event.currentTarget) { this.episodeMenu.swallowClick = null; return; }
      if (this.episodeMenu) this.episodeMenu.swallowClick = null;
      if (this.pending || this.plugin.busy || this.detail !== detail) return;
      if (row.type === 2) {
        const control = event?.currentTarget;
        if (control) this.episodeMenu.open(control, row, detail, control.dataset.episodeLabel || "");
        this.episodeMenu.el?.querySelector(".ml-episode-menu-close")?.focus();
        return;
      }
      this.apply({ kind: "episode", id: row.episode.id, value: 2 }, row.type);
    }
    async apply(action, expected) {
      if (this.pending || !this.detail) { this.pendingFocus = null; return; }
      const id = this.selectedId;
      if (action.kind === "episode" && this.el.contains(this.el.ownerDocument.activeElement)) this.pendingFocus = `[data-episode-id="${action.id}"]`;
      this.pending = true;
      this.episodeMenu?.close();
      this.updateBusy();
      try {
        const detail = await this.plugin.applyBangumiAction(id, action, expected);
        if (this.disposed || this.selectedId !== id) return;
        this.detail = detail;
        if (action.kind === "book") delete this.bookDraft[action.field];
      } catch (e) { if (this.selectedId === id) this.showError(e); }
      finally {
        this.pending = false;
        if (!this.disposed && this.selectedId === id) { this.renderDetail(); this.detailDirty = false; }
        this.updateBusy();
        this.restoreFocus();
        this.flushDeferredRefresh();
      }
    }
  }

  class LibraryView extends ItemView {
    constructor(leaf, plugin) { super(leaf); this.plugin = plugin; }
    getViewType() { return "media-library-view"; }
    getDisplayText() { return "AnimeStream"; }
    getIcon() { return "library"; }
    async onOpen() {
      this.contentEl.addClass("ml-library-view");
      this.panel = new LibraryPanel(this.plugin, this.contentEl, this);
      this.ready = this.panel.mount();
      await this.ready;
    }
    async showSubject(id) {
      await this.ready;
      if (this.panel && !this.panel.disposed) await this.panel.select(id);
    }
    async showHistoryTarget(id, eventId, record, options) {
      await this.ready;
      if (!this.panel || this.panel.disposed) return;
      await this.panel.selectHistory(id, eventId, record, { ...options, localOnly: true });
      if (this.panel.selectedId !== id || this.panel.subjectTab !== "activity") return;
      const target = eventId && this.panel.content.querySelector(`[data-history-time="${eventId}"]`);
      (target || this.panel.content.querySelector(".ml-item-history"))?.scrollIntoView({ block: "center" });
      target?.focus({ preventScroll: true });
    }
    async onClose() { this.panel?.dispose(); }
  }
  return { LibraryView, LibraryPanel };
};
