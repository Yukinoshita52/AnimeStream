"use strict";

function renderSettings(el, plugin, { Setting, Notice }) {
  new Setting(el).setName("启用本地调试日志")
    .setDesc("记录请求阶段、耗时、状态码和重试情况。关闭后停止新增日志，已有日志仍保留。日志不会记录 Token、Cookie、密码或请求与响应正文。")
    .addToggle(toggle => toggle.setValue(plugin.settings.debugLogging === true).onChange(async enabled => {
      plugin.settings.debugLogging = enabled;
      await plugin.save();
      if (enabled) plugin.logger.record("logging.enabled");
    }));
  new Setting(el).setName("Bangumi 单次请求超时")
    .setDesc("排队时间不计入超时。临时错误只对读取请求重试一次，进度写入不会自动重试。")
    .addDropdown(dropdown => dropdown.addOptions({ 15: "15 秒", 30: "30 秒", 60: "60 秒", 120: "120 秒" })
      .setValue(String(plugin.settings.bangumiTimeoutSeconds || 30)).onChange(async value => {
        plugin.settings.bangumiTimeoutSeconds = Number(value); await plugin.save();
      }));
  new Setting(el).setName("Bangumi 连接诊断").setDesc("只校验当前账号连接，不刷新全部收藏，也不提交观看进度。")
    .addButton(button => button.setButtonText("测试 Bangumi 连接").onClick(() => plugin.run(() => plugin.testBangumiConnection())));
  const files = new Setting(el).setName("已有调试日志");
  const refresh = async () => {
    try {
      const summary = await plugin.logger.summary();
      files.setDesc(`${plugin.logger.folder} · ${summary.count} 个文件，${(summary.bytes / 1024).toFixed(1)} KiB。单文件约 1 MiB，最多保留 7 个。${summary.error}`);
    } catch { files.setDesc("日志目录无法读取，请检查文件访问权限。"); }
  };
  files.addButton(button => button.setButtonText("打开日志目录").onClick(() => plugin.run(() => plugin.openDebugFolder())))
    .addButton(button => button.setButtonText("清空已有日志").onClick(async () => {
      button.setDisabled(true);
      try { const count = await plugin.logger.clear(); new Notice(`已清空 ${count} 个本地调试日志文件`); }
      catch { new Notice("日志清理失败，请检查目录访问权限"); }
      finally { button.setDisabled(false); await refresh(); }
    }));
  void refresh();
}

module.exports = { renderSettings };
