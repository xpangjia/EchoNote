# 系统架构

React 通过 Hono 的本机 JSON 接口和 SSE 读取事件。Bun 运行服务并持有 SQLite 资料库实例锁。每个库独立保存音轨和配置。启动先取得实例锁并绑定端口，再迁移和恢复中断任务。

```mermaid
flowchart LR
  U[React] --> A[Hono]
  A --> P[任务调度]
  P --> D[平台解析或本地文件]
  D -->|视频号仅有预览| W[待补充]
  W --> S
  D --> S[字幕或分块语音识别]
  S --> B[(SQLite 原文修订)]
  B --> L[可选文字任务]
  L --> C[总结版本]
  L --> T[翻译草稿]
  T -->|逐段匹配通过| V[成功版本]
  B --> R[文稿、回听、导出]
  V --> R
  P -. SSE .-> U
```

## 写入顺序

- `server/db/store.ts` 维护条目状态、段落和修订。切片和进度同一事务提交，包括静音段。重试时先复用已有原文和可用音轨。摘要记录生成时修订号与覆盖段数。
- `server/db/translation-versions.ts` 按笔记和目标语言管理任务。每次尝试有独立 job_id。保存、失败和完成时核对任务所有权，原文改变时旧任务不能发布结果。完整版本写成只读快照，成功指针切换与结果写入在同一事务中。
- `shared/reader.ts` 以当前原文为准，用段号、起止毫秒和原文逐一比对。旧译缺失不占用原文位置。跨笔记搜索使用 SQLite 字符串匹配，扫描标题、作者、链接、正文、总结及当前匹配的译文，适合个人资料库。
- `shared/engines.ts` 区分转写、总结及翻译设置。浏览器请求携带设置修订标识，匹配后才调用对应连接。上传本地媒体时额外核对语音目标。模型测试使用固定样本或用户选择的短音频。
- `server/services/media-access.ts` 校验内置下载和代理的协议、域名与响应类型。yt-dlp 是独立外部工具，拥有自己的网络行为。远程地址校验参考 [OWASP 出站请求防护指南](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)。

## 资料库顺序

SQLite 中 `library_rank` 用负一表示归档，零表示普通笔记，正数表示置顶顺序。旧笔记默认是普通笔记。最新置顶的笔记在最前面，重复设置同一状态不会重新排序。归档与恢复不改写文稿或修改时间。列表和搜索接口包含所有状态，侧边栏按当前分区显示。

归档通过 archive_folders 和 items.folder_id 关联，未分类为 NULL。删除文件夹保留笔记，取消归档清除关联。视频号只有预览时进入 awaiting_media，补入媒体或字幕后沿用原笔记 ID。语音转写在合并时间轴前检查连续密集重复，本机模式只重试异常区间一次，复查不通过则跳过本次分片提交并提示用户。

## 常用接口

| 操作 | 接口 |
| --- | --- |
| 状态、配置、连接测试 | GET /api/ready、GET /api/settings、POST /api/settings/test |
| 导入链接、字幕、媒体 | POST /api/items、/api/subtitles?name=...、/api/local-media?name=... |
| 把本地字幕补入因限流或人机验证失败且无稿、无音轨的 YouTube 笔记 | POST /api/subtitles?name=example.vtt&itemId=...，请求体为原始 UTF-8 文件 |
| 管理归档文件夹 | POST /api/folders、PATCH 或 DELETE /api/folders/:id。归档时可指定 folderId |
| 补入视频号媒体或字幕 | POST /api/local-media 或 /api/subtitles，查询参数 name、itemId |
| 下载音频或视频 | POST /api/items/:id/download/:kind 准备下载，GET 返回的本机地址。kind 为 audio 或 video |
| 移除原视频副本 | DELETE /api/items/:id/video-cache |
| 置顶、取消置顶、归档、恢复 | PATCH /api/items/:id/library，提交 `libraryState`，可取 `pinned`、`active`、`archived` |
| 列表和详情 | GET /api/items?q=...、GET /api/items/:id |
| 暂停、重试、续转 | POST /api/items/:id/cancel、/retry、/continue |
| 总结、翻译、取消单语种翻译 | POST /api/items/:id/summaries、/translations、/translations/:lang/cancel |
| 历史快照 | GET /api/items/:id/translations/:lang/versions/:versionId |
| 导出 PDF | POST /api/items/:id/export/pdf，提交文稿修订号、简介开关、总结版本 ID 及文稿排版选项，返回 PDF 文件 |
| 下载双语字幕 | GET /api/items/:id/export?type=transcript&mode=bilingual&lang=zh&format=srt |

网页从设置取得 revision，使用引擎的操作带 X-EchoNote-Revision。配置变化返回 409。旧脚本显式传 autoSummarize 和 autoTranslate 两项，避免省略总结开关时触发兼容行为。接口用于可信本机进程，不提供网络用户认证。

## PDF 导出

请求体示例为 `{"revision":3,"intro":true,"summaryId":null,"transcript":{"mode":"bilingual","lang":"zh"}}`。修订号来自详情的 `transcriptRevision`。仅原文用 `{"mode":"source"}`，仅译文用 `{"mode":"translated","lang":"zh"}`。不导出总结或文稿时将对应字段设为 null。

后端从当前笔记取内容并校验版本与译文匹配情况。无有效选项返回 400，文稿修订、可用语言或总结版本变动导致选择失效时返回 409。每次打开独立的无头浏览器，禁用脚本、网络和外部资源，按 A4 打印样式生成文件。每个服务同时生成一份，取消或完成后关闭浏览器。请求不接受任意 HTML、文件路径或渲染地址。
