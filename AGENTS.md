# AnimeStream

- 本仓库是AnimeStream插件源码，GitHub目标为Yukinoshita52/AnimeStream，公开提交前检查敏感数据。原media-library仓库不修改。
- 当前版本以 manifest.json 为准，按SemVer维护。展示名称AnimeStream，内部ID和安装目录继续media-library以兼容旧配置、Obsidian协议和qBittorrent任务标签；用户2026-10-31进一步要求数据目录改为AnimeStream，迁移原MediaLibrary的文件、路径配置及qBittorrent位置，保留手动暂停与做种限制。
- 部署到用户明确指定的 Obsidian 库。修改源码后同步部署代码；严禁覆盖该位置的data.json、活动缓存、日志、备份和cache。重载前等待后台工作结束，保留未保存草稿，临时关闭的自动开关必须恢复。
- 不提交Vault、用户收藏 / 历史 / 下载记录、实际媒体、钥匙串、Token、私人RSS、调试产物或本机配置。版本库只保留代码、纯测试数据和文档。日志不记录认证头、URL令牌或请求 / 响应正文。
- 整个插件永久禁止删除Bangumi已有活动。历史删除 / 恢复 / 改时间只作用于本地；正常收藏、评分和章节当前状态同步保持原语义。
- 自动新增下载只在Obsidian运行、全局及作品开关开启时执行。手动状态检查只读；不因重载 / 修复提交用户草稿、开启规则、移动任务或恢复手动暂停。
- 插件任务持续做种，分享率目标至少1，保留更高值或无限分享，关闭提前时限，达标只停止并保留任务与文件。
- 前端布局修改先草图、按用户确认实现。纯名称修正不需要重新设计。
- 无npm依赖或构建步骤，运行Node内置测试：node --test tests/*.test.js。Windows符号链接权限受限时，记录未通过的环境边界，不把未执行的检查声称为通过。原生界面检查使用模拟数据，不修改真实任务或Bangumi活动。
- 版本同步更新manifest.json、versions.json、User-Agent、README、CHANGELOG及docs/验收记录.md。测试结果与实机限制必须如实记录。
- 章节以Bangumi各章节airdate按UTC+8判断：已到首播日的未看格子浅灰实底，未来格子深灰虚线；看过 / 想看 / 抛弃保留原标记色，未知日期保持中性。日期到达不代表已确认具体放送时刻，不猜周更或禁用未来章节；跨日 / 恢复焦点只更新DOM，不请求网络或写进度，退出页面清理监听。
