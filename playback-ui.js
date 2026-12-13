"use strict";

const SUGGESTED = 0.5;

async function playEpisode(panel, fm, episodeId) {
  const opening = panel.playbackOpening ||= new Set();
  if (opening.has(fm.bgm_id)) return;
  opening.add(fm.bgm_id);
  try {
    await panel.plugin.playback.play(fm, episodeId);
    if (!panel.disposed) panel.renderWatching();
  } catch (e) { panel.showError(e); }
  finally { opening.delete(fm.bgm_id); }
}

async function hydrateCard(panel, card, fm, { button }) {
  let state;
  try { state = await panel.plugin.playback.cardState(fm); } catch { return; }
  if (!state || panel.disposed || !card.isConnected) return;
  const id = fm.bgm_id, plus = card.querySelector(".ml-watch-next");
  if (plus) plus.hidden = true;
  const actions = card.createDiv({ cls: "ml-watch-actions" }), title = fm.title || String(id);
  const play = button(actions, state.mode === "next" ? `▶ 第 ${state.sort} 集` : "▶", () => playEpisode(panel, fm, state.episodeId),
    `ml-watch-play${state.mode === "played" ? " is-replay" : ""}`);
  play.setAttribute("aria-label", `${title}：播放第 ${state.sort} 集`);
  if (state.mode === "played") {
    const done = button(actions, "看过", event => { if (event.detail <= 1) panel.markPlayed(id, state); }, "ml-watch-done");
    done.dataset.write = "true";
    done.setAttribute("aria-label", `${title}：第 ${state.sort} 集标记为看过`);
    panel.updateBusy();
  }
}

function markEpisodes(panel, board) {
  for (const control of board.querySelectorAll("[data-episode-id]")) {
    control.classList.toggle("has-file", !!panel.localFiles?.has(Number(control.dataset.episodeId)));
  }
}

function renderLocal(panel, parent, detail, { button }) {
  const fm = detail.note.fm, id = fm.bgm_id, playback = panel.plugin.playback;
  const row = parent.createDiv({ cls: "ml-local-row" });
  panel.localFiles = null;
  panel.updateNextLocal?.();
  const bind = text => button(row, text, () => openBinding(panel, detail), "ml-text-button ml-local-bind");
  if (!playback.binding(id)) {
    row.createEl("strong", { text: "本地资源" });
    row.createSpan({ text: "未绑定" });
    bind("绑定目录");
    return;
  }
  const load = () => playback.detailState(id, detail.episodes || []).then(state => {
    if (panel.disposed || panel.detail !== detail || !row.isConnected) return;
    row.empty();
    row.createEl("strong", { text: "本地资源" });
    row.createSpan({ text: state.label, cls: "ml-local-name" }).title = state.label;
    if (state.missing) row.createSpan({ text: "目录不存在" });
    else row.createSpan({ text: localSummary(state) });
    if (state.binding.folder && !state.missing) {
      button(row, "打开目录", () => {
        require("./download-folders").openFolder(require("node:path").join(playback.root, state.binding.folder)).catch(e => panel.showError(e));
      }, "ml-text-button");
    }
    if (!state.missing && (state.choosable || state.numbering !== "auto")) {
      button(row, "编号方式", () => openNumbering(panel, detail, state.numbering), "ml-text-button ml-local-numbering");
    }
    bind("更改");
    panel.localFiles = state.files;
    const board = panel.content?.querySelector(".ml-episode-board");
    if (board) markEpisodes(panel, board);
    panel.updateNextLocal?.();
  }).catch(e => {
    if (panel.disposed || panel.detail !== detail || !row.isConnected) return;
    row.empty();
    row.createEl("strong", { text: "本地资源" });
    row.createSpan({ text: `扫描失败：${e instanceof panel.plugin.core.LibraryError ? e.message : "请检查资源目录"}`, cls: "ml-region-error" });
    button(row, "重试", () => { playback.invalidate(id); row.empty(); row.createSpan({ text: "正在扫描本地文件…" }); load(); }, "ml-text-button ml-local-retry");
  });
  load();
}

function localSummary(state) {
  const unknown = state.unmatched - (state.ambiguous || 0);
  return `${state.count} 个视频${state.ambiguous ? ` · ${state.ambiguous} 个文件编号待确认` : ""}${unknown ? ` · ${unknown} 个文件未识别` : ""}`;
}

function numberingExamples(episodes, field) {
  const values = episodes.filter(row => row.episode.type === 0).map(row => Number(row.episode[field] ?? row.episode.sort))
    .filter(Number.isFinite).sort((a, b) => a - b).slice(0, 3);
  return values.length ? `${values.join("、")}…` : "";
}

function openNumbering(panel, detail, current) {
  const playback = panel.plugin.playback, fm = detail.note.fm, episodes = detail.episodes || [];
  const sort = numberingExamples(episodes, "sort"), ep = numberingExamples(episodes, "ep");
  const choices = [
    ["auto", "自动判断", "无法确定时保留待确认，不猜测"],
    ["sort", "连续编号", sort && `文件编号对应页面编号 ${sort}`],
    ["ep", "季内集数", ep && `文件编号对应第 ${ep} 话`]
  ];
  class NumberingModal extends playback.Modal {
    onOpen() {
      this.setTitle(`《${fm.title || fm.bgm_id}》的文件编号方式`);
      const list = this.contentEl.createDiv({ cls: "ml-bind-list" });
      for (const [value, label, hint] of choices) {
        const row = list.createEl("button", { cls: `ml-bind-item ml-numbering-item${value === current ? " is-suggested" : ""}` });
        row.type = "button"; row.dataset.numbering = value;
        row.setAttribute("aria-pressed", String(value === current));
        row.createSpan({ text: `${value === current ? "● " : "○ "}${label}` });
        if (hint) row.createSpan({ text: hint, cls: "ml-muted" });
        row.addEventListener("click", async () => {
          try {
            if (value !== current) await playback.setNumbering(fm.bgm_id, value);
            this.close();
            if (!panel.disposed && panel.detail === detail) panel.renderDetail();
          } catch (e) { panel.showError(e); }
        });
      }
    }
    onClose() { this.contentEl.empty(); }
  }
  new NumberingModal(panel.plugin.app).open();
}

function openBinding(panel, detail) {
  const playback = panel.plugin.playback, fm = detail.note.fm;
  const { rankCandidates } = require("./playback");
  class BindModal extends playback.Modal {
    onOpen() {
      this.setTitle(`为《${fm.title || fm.bgm_id}》绑定资源目录`);
      const search = this.contentEl.createEl("input", { cls: "ml-bind-search", attr: { type: "search", placeholder: "搜索目录", "aria-label": "搜索目录" } });
      const list = this.contentEl.createDiv({ cls: "ml-bind-list" });
      const show = items => {
        list.empty();
        const query = search.value.trim().toLowerCase(), rows = items.filter(item => item.label.toLowerCase().includes(query));
        if (!rows.length) list.createEl("p", { text: "资源保存目录下没有可绑定的视频", cls: "ml-muted" });
        for (const item of rows) {
          const row = list.createEl("button", { cls: `ml-bind-item${item.score >= SUGGESTED ? " is-suggested" : ""}` });
          row.type = "button";
          row.createSpan({ text: `${item.score >= SUGGESTED ? "★ " : ""}${item.label}` });
          row.createSpan({ text: `${item.count} 个视频`, cls: "ml-muted" });
          row.addEventListener("click", async () => {
            try {
              await playback.bind(fm.bgm_id, item);
              this.close();
              if (!panel.disposed && panel.detail === detail) panel.renderDetail();
            } catch (e) { panel.showError(e); }
          });
        }
      };
      playback.candidates().then(items => {
        const ranked = rankCandidates(items, [fm.title, fm.original_title].filter(Boolean));
        search.addEventListener("input", () => show(ranked));
        show(ranked);
        search.focus();
      }).catch(e => { this.close(); panel.showError(e); });
    }
    onClose() { this.contentEl.empty(); }
  }
  new BindModal(panel.plugin.app).open();
}

module.exports = { hydrateCard, renderLocal, markEpisodes, playEpisode };
