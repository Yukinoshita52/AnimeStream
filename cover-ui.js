"use strict";

function renderSettings(el, plugin, { Setting, Notice }) {
  new Setting(el).setName("封面缓存")
    .setDesc("浏览时保存封面，离线也能显示。关闭后直接加载网络图片，已有缓存保留。")
    .addToggle(toggle => toggle.setValue(plugin.settings.coverCache !== false).onChange(async enabled => {
      plugin.settings.coverCache = enabled; plugin.covers.invalidate(); await plugin.save();
      for (const panel of plugin.panels) {
        panel.resetCovers?.();
        if (panel.selectedId) panel.renderDetail(); else { panel.renderWatching?.(); panel.renderRows(); }
      }
    }));
  const files = new Setting(el).setName("已有封面缓存");
  const refresh = async () => {
    try {
      const summary = await plugin.covers.summary();
      files.setDesc(`${summary.count} 张，${(summary.bytes / 1024 / 1024).toFixed(1)} MiB。最多保留 1,500 张 / 256 MiB，超出时清理最早下载的图片。`);
    } catch { files.setDesc("封面缓存目录无法读取，请检查文件访问权限。"); }
  };
  files.addButton(button => button.setButtonText("刷新统计").onClick(refresh))
    .addButton(button => button.setButtonText("清空封面缓存").onClick(async () => {
      button.setDisabled(true);
      try {
        const count = await plugin.covers.clear();
        for (const panel of plugin.panels) panel.resetCovers?.();
        new Notice(`已清空 ${count} 个封面缓存文件，再次浏览时会重新下载`);
      }
      catch { new Notice("封面缓存清理失败，请检查目录访问权限"); }
      finally { button.setDisabled(false); await refresh(); }
    }));
  void refresh();
}

module.exports = { renderSettings };
