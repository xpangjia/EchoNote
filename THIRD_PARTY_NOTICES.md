# 第三方组件与版权声明

[EchoNote 的 MIT 许可](LICENSE)适用于本项目自行创作的部分。依赖、工具、图标和模型保留各自的许可与版权。源码包不捆绑 node_modules、编译产物、可执行程序、模型权重或用户的媒体。文档中的界面截图使用项目自建的示例内容。

## 随源码提供的声明

- [锁定版本和许可标识](licenses/dependencies.md)列出 bun.lock 中的 270 个依赖条目，包含可选的平台工具。
- [许可与版权原文](licenses/third-party-licenses.txt)覆盖 114 个运行依赖及另外 74 个开发、构建依赖。保留包中附带的 LICENSE、NOTICE、版权文本及 Lucide 图标所涉及的 Feather MIT 声明。相同文本按来源合并。
- `bun-types@1.4.5` 的清单声明 MIT，该版本 npm 包未附独立许可文件，参见 [Bun 对应版本的许可](https://github.com/oven-sh/bun/blob/bun-v1.4.5/LICENSE.md)。仅作为可选或平台特定依赖的其余 82 项列出许可标识，无随包二进制文件。

| 直接依赖 | 用途 | 上游声明 |
| --- | --- | --- |
| React、React DOM、Motion | 页面、交互和动画 | MIT |
| Lucide React | 界面图标 | ISC，部分源自 Feather 的图标适用 MIT |
| React Markdown、remark-gfm、micromark-util-decode-string | 渲染 Markdown 和还原简介中的字符实体 | MIT |
| Hono、Zod | 本机 HTTP 服务和输入校验 | MIT |
| Tailwind CSS、Vite 及对应插件 | 样式和前端构建 | MIT |
| TypeScript、Playwright Core | 静态检查、本机 PDF 渲染和端到端测试 | Apache-2.0 |

依赖更新后按[贡献说明](CONTRIBUTING.md)重新生成并核对声明。若另外分发构建后的网页、安装包或原生程序，请按实际包含的版本和构建选项复核许可证，保留适用的版权、许可与 NOTICE，并按各许可处理修改标记和源码提供要求。

## 另行安装的工具

| 工具 | 作用 | 上游说明 |
| --- | --- | --- |
| Bun | 运行服务、安装依赖与测试 | [Bun 及其运行时依赖](https://github.com/oven-sh/bun/blob/main/LICENSE.md) |
| Chrome 或 Chromium | 可选的 PDF 导出和端到端测试，由用户自行安装 | [Chrome](https://www.google.com/chrome/) 和 [Chromium](https://www.chromium.org/) |
| FFmpeg、ffprobe | 音频探测、提取和切片 | [许可随构建配置变化](https://www.ffmpeg.org/legal.html) |
| whisper.cpp | 可选的本机语音识别 | [程序许可](https://github.com/ggml-org/whisper.cpp/blob/master/LICENSE)，权重另查所选模型的说明 |
| yt-dlp | 可选的链接解析和下载 | [上游分发说明](https://github.com/yt-dlp/yt-dlp#licensing) |
| Ollama | 可选的文字模型服务 | [程序许可](https://github.com/ollama/ollama/blob/main/LICENSE)和[模型目录](https://ollama.com/library) |

第三方工具的许可不授予平台内容的使用权。请另行确认媒体、字幕、所选模型和服务的使用条件。
