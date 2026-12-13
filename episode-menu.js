"use strict";

class EpisodeMenu {
  constructor(panel, { button, icon }) {
    Object.assign(this, { panel, button, icon, doc: panel.el.ownerDocument });
    this.outside = event => {
      if (!this.el || this.el.contains(event.target)) return;
      if (event.target === this.trigger) return;
      this.swallowClick = event.target.closest?.(".ml-episode") || null;
      this.close();
    };
    this.key = event => { if (event.key === "Escape" && this.el) { event.preventDefault(); event.stopPropagation(); this.close(true); } };
    this.scroll = event => { if (!this.el?.contains(event.target)) this.close(); };
    this.resize = () => this.close();
    this.doc.addEventListener("pointerdown", this.outside, true);
    this.doc.addEventListener("keydown", this.key, true);
    this.doc.addEventListener("scroll", this.scroll, true);
    this.doc.defaultView.addEventListener("resize", this.resize);
  }
  attach(control, row, detail, label) {
    const showAndFocus = () => {
      this.open(control, row, detail, label);
      this.el?.querySelector(".ml-episode-menu-action:not(:disabled)")?.focus();
    };
    control.setAttribute("aria-haspopup", "dialog"); control.setAttribute("aria-expanded", "false");
    control.addEventListener("contextmenu", event => { event.preventDefault(); showAndFocus(); });
    control.addEventListener("keydown", event => {
      if (event.key === "ArrowDown" || event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
        event.preventDefault(); showAndFocus();
      }
    });
  }
  scheduleClose() {
    clearTimeout(this.leaveTimer);
    this.leaveTimer = setTimeout(() => { if (!this.el?.contains(this.doc.activeElement)) this.close(); }, 180);
  }
  open(control, row, detail, label) {
    clearTimeout(this.leaveTimer);
    const p = this.panel;
    if (p.disposed || p.pending || p.plugin.busy || p.detail !== detail || !control.isConnected) return;
    if (this.trigger === control && this.el) return;
    this.close(); this.trigger = control; control.setAttribute("aria-expanded", "true");
    const ep = row.episode, meta = p.plugin.core.mediaInfo(detail.note.fm), labels = { 0: "撤销", 1: `想${meta.verb}`, 2: meta.done, 3: "抛弃" };
    const el = this.el = this.doc.body.createDiv({ cls: "ml-episode-popover ml-cel", attr: { role: "dialog", "aria-label": `${label}操作` } });
    el.addEventListener("focusout", event => { if (!el.contains(event.relatedTarget) && event.relatedTarget !== control) this.scheduleClose(); });
    el.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const buttons = [...el.querySelectorAll(".ml-episode-menu-action:not(:disabled)")], index = buttons.indexOf(this.doc.activeElement);
      if (index < 0 || !buttons.length) return;
      event.preventDefault();
      buttons[event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length].focus();
    });
    const heading = el.createDiv({ cls: "ml-episode-menu-heading" });
    heading.createSpan({ text: `${label} · ${ep.name || ep.name_cn || ""}` });
    const close = this.button(heading, "", () => this.close(true), "ml-episode-menu-close");
    close.setAttribute("aria-label", "关闭章节菜单"); this.icon(close, "x");
    const body = el.createDiv({ cls: "ml-episode-menu-body" }), actions = body.createDiv({ cls: "ml-episode-menu-actions" });
    const choose = (action, expected, event) => {
      if (event?.detail > 1) return;
      p.pendingFocus = `[data-episode-id="${ep.id}"]`; this.close(); p.apply(action, expected);
    };
    const add = (text, value) => {
      const action = this.button(actions, text, event => choose({ kind: "episode", id: ep.id, value }, row.type, event), `ml-episode-menu-action${row.type === value ? " is-current" : ""}`);
      action.dataset.episodeAction = String(value); action.dataset.write = "true";
      action.dataset.unavailable = String(row.type === value); action.disabled = row.type === value;
      action.setAttribute("aria-pressed", String(row.type === value));
    };
    if (p.localFiles?.has(ep.id)) {
      const play = this.button(actions, "▶ 播放", () => { this.close(); require("./playback-ui").playEpisode(p, detail.note.fm, ep.id); }, "ml-episode-menu-action ml-episode-menu-play");
      play.dataset.episodeAction = "play";
    }
    if (row.type !== 2) {
      add(meta.done, 2);
      if (ep.type === 0) {
        const until = this.button(actions, `${meta.verb}到`, event => {
          try {
            const ids = p.plugin.core.episodeRange(detail.episodes, ep.id), expected = Object.fromEntries(ids.map(id => [id, detail.snapshot.episodes[id]]));
            choose({ kind: "episode_until", id: ep.id }, expected, event);
          } catch (e) { p.showError(e); }
        }, "ml-episode-menu-action");
        until.dataset.episodeAction = "until"; until.dataset.write = "true";
        until.title = `将本篇截至 ${ep.sort} 的章节标记为${meta.done}`;
      }
    }
    add(labels[1], 1); add(labels[3], 3);
    if (row.type === 2) { add(labels[0], 0); add(labels[2], 2); }
    const info = body.createDiv({ cls: "ml-episode-menu-info" });
    if (ep.name_cn) info.createDiv({ text: `中文标题：${ep.name_cn}` });
    const noun = this.panel.plugin.core.mediaInfo(detail.note.fm).id === 3 ? "发行" : "首播";
    info.createDiv({ text: `${noun}：${require("./episode-airing").description(ep.airdate, Date.now(), noun)}` });
    info.createDiv({ text: `时长：${ep.duration || "未提供"}` });
    body.createEl("a", { text: "章节详情 ↗", href: `https://bgm.tv/ep/${ep.id}`, cls: "ml-episode-menu-link", attr: { target: "_blank", rel: "noopener noreferrer" } });
    const rect = control.getBoundingClientRect(), view = this.doc.defaultView;
    el.style.width = `${Math.min(360, view.innerWidth - 16)}px`; el.style.maxHeight = `${view.innerHeight - 16}px`;
    const box = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(rect.left, view.innerWidth - box.width - 8))}px`;
    el.style.top = `${Math.max(8, rect.bottom + 8 + box.height <= view.innerHeight - 8 ? rect.bottom + 8 : rect.top - box.height - 8)}px`;
    p.updateBusy();
  }
  close(focus = false) {
    clearTimeout(this.leaveTimer);
    const trigger = this.trigger;
    this.el?.remove(); this.el = null; this.trigger = null;
    trigger?.setAttribute("aria-expanded", "false");
    if (focus && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }
  dispose() {
    this.close();
    this.doc.removeEventListener("pointerdown", this.outside, true); this.doc.removeEventListener("keydown", this.key, true);
    this.doc.removeEventListener("scroll", this.scroll, true); this.doc.defaultView.removeEventListener("resize", this.resize);
  }
}
module.exports = { EpisodeMenu };
