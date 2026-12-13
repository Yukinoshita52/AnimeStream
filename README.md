# AnimeStream

在 Obsidian 里管理 Bangumi 收藏的桌面端插件：追番进度、评分、观看历程，以及通过 qBittorrent 自动下载新番。

当前版本 **1.7.1**，变化见 [CHANGELOG](CHANGELOG.md)。

## 功能

- **追番**：正在看的作品、进度和每周放送日集中在一处，`+1` 标记下一集。
- **收藏**：五类媒体（动画、书籍、音乐、游戏、三次元）以海报网格浏览，可按状态、类型、个人标签筛选和排序。
- **进度同步**：章节、状态、评分、书籍话数和卷数与 Bangumi 双向同步；自动刷新只读。
- **回顾**：年度活动热力图、按月的观看时间轴，支持多次观看和本地修正观看日期。
- **每日放送**：按星期查看正在追的番。
- **自动下载**：从蜜柑计划私人 RSS 发现资源，按作品选择发布组和版本，交给 qBittorrent 下载并持续做种；会学习发布时间，及时发现新资源。

插件绝不删除 Bangumi 上已有的活动记录。

## 安装

需要 Obsidian 1.11.4 及以上的桌面版（Windows 或 macOS）。自动下载需要另外运行 qBittorrent。

```bash
git clone https://github.com/Yukinoshita52/AnimeStream.git
cd AnimeStream
node scripts/install-to-vault.js <你的库目录>
```

然后在 Obsidian 的 **设置 → 第三方插件** 中启用 **AnimeStream**。插件由多个文件组成，不能只复制 `main.js`。

### 升级

1. 先备份整个库。从旧版本升级可能触发数据迁移，插件会自动备份原文件，但仍建议自己再备一份。
2. 重新运行安装脚本，加 `--prune` 清掉旧版本留下的代码文件。
3. 在 Obsidian 中重载插件。

从 Media Library（1.0 之前的名字）升级时：数据目录会从 `MediaLibrary/` 迁移到 `AnimeStream/`。迁移时请保持 qBittorrent 运行，插件会同步更新已有任务的路径。插件 ID 仍是 `media-library`，原有配置、钥匙串引用和下载任务都继续有效。不要以新名字另建一个插件目录。

## 文档

| 你想 | 看这里 |
| --- | --- |
| 学会使用 | [使用指南](docs/user/使用指南.md)，在插件设置里也能打开 |
| 了解代码结构、数据格式、开发和测试 | [开发文档](docs/README.md#开发者) |
| 查看设计方案、调研和验收记录 | [文档索引](docs/README.md) |
