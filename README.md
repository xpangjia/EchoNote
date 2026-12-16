# EchoNote · 声迹笔记

**v1.0.0** · [MIT](LICENSE) · 本机优先 · macOS Apple Silicon 已验证

把播客、视频、录音和字幕整理成可以搜索、回听、翻译和导出的个人笔记。EchoNote 在本机运行，笔记保存在当前电脑。**只想读字幕？装好 Bun 和项目依赖就能开始，无需 Ollama、模型或 API Key。**

[快速开始](#快速开始) · [依赖与推荐模型](#依赖与推荐模型) · [导入自己的内容](#导入自己的内容) · [配置模型](docs/model-guide.md) · [排查问题](docs/troubleshooting.md) · [备份与恢复](docs/release.md)

![EchoNote 的文稿页。上方切换原文或双语，下面是按时间对齐的中英文示例。](docs/reader.png)

*图中是「城市的声音地图」和示例译文。首次打开示例只会保存中文原文。*

## 快速开始

1. 下载并解压项目源码，或克隆仓库。安装 [Bun](https://bun.sh/docs/installation)，本项目使用 `1.3.11`。在包含 `package.json` 的目录打开终端。
2. 执行以下命令。首次安装依赖需要联网。看到服务地址后，保持这个终端运行。

```sh
bun --version
bun install --frozen-lockfile
bun run preview
```

3. 在浏览器打开 [http://127.0.0.1:22604/](http://127.0.0.1:22604/)。macOS 也可在另一个终端运行 `open http://127.0.0.1:22604/`。
4. 点 **打开示例文稿**。在文稿里搜索「卷帘门」，会从三段中找到一段。点 **导出 → SRT** 下载带时间戳的完整三段字幕。按 `Ctrl+C` 停止服务，下次运行 `bun run preview` 可以继续阅读。

预览库在 `data/preview/`，重启会保留笔记。想长期使用，先看下方的[资料库说明](#资料库与隐私)，选择一个固定的启动方式。

## 依赖与推荐模型

只安装你会用到的工具。React、Hono、Vite、Tailwind CSS 等项目依赖由 Bun 按锁文件安装。外部工具和模型需要另行准备。

| 任务 | 需要安装 | 推荐起点 |
| --- | --- | --- |
| 阅读、检索、管理和导出 | [Bun 1.3.11](https://bun.sh/docs/installation) 和现代浏览器 | 打开示例或导入字幕即可 |
| 从 YouTube、B 站取字幕 | [yt-dlp](https://github.com/yt-dlp/yt-dlp#installation)，YouTube 另需兼容的 [JS 运行时和 EJS 组件](https://github.com/yt-dlp/yt-dlp/wiki/EJS) | 在「引擎设置 → 平台解析」检查工具。已有字幕可跳过 |
| 本机转写音频 | [FFmpeg 和 ffprobe](https://ffmpeg.org/download.html)、[whisper.cpp](https://github.com/ggml-org/whisper.cpp) | 多语种 [ggml-small.bin](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small.bin)，适合从中英文短音频开始。放入主目录的 `models/` 后在设置中选择 |
| 本机总结、翻译、精校 | [Ollama](https://ollama.com/download) 和文字模型 | 可先试 [qwen2.5:7b](https://ollama.com/library/qwen2.5:7b)。先做「测试逐段翻译」，再处理长视频 |
| 使用远程模型 | 语音服务仍需 FFmpeg 和 ffprobe。文字服务无需安装 Ollama | 填写服务地址、模型 ID 和密钥。先核对数据去向和费用 |
| 运行完整的开发测试 | FFmpeg、ffprobe、Chrome 或 Chromium | 详见[贡献指南](CONTRIBUTING.md)。安装 yt-dlp 后可额外验证本机字幕端点 |

macOS 已安装 Homebrew 时，可以按需运行下列命令。第一行安装媒体工具，第二行检查路径。最后一行仅在安装并启动 Ollama 后运行，会下载模型。

```sh
brew install ffmpeg whisper.cpp yt-dlp
command -v ffmpeg ffprobe whisper-cli yt-dlp
ollama pull qwen2.5:7b
```

打开「引擎设置」，点「重新检测」。选好模型、测试并保存。按[模型指南](docs/model-guide.md)核对安装路径、远程连接与独立翻译设置。

## 导入自己的内容

点 **新建笔记**，按手头的材料选择入口。请只处理你有权使用的内容。

| 手头的材料 | 操作 | 需要准备 |
| --- | --- | --- |
| SRT / VTT 字幕 | 点「导入本地字幕」，选 UTF-8 文件 | 最大 2 MiB、12,000 段。无需模型 |
| 录音、音频或视频 | 点「导入本地音视频」，选 MP3、WAV、M4A、MP4、MOV 等文件 | FFmpeg、ffprobe 和语音引擎。最长 6 小时、最大 512 MiB。只保留首条音轨 |
| YouTube、B 站 | 粘贴链接，点「获取文稿」。优先读取字幕，没有可用字幕才尝试音频转写 | [yt-dlp](https://github.com/yt-dlp/yt-dlp#installation) 和相应[运行环境](https://github.com/yt-dlp/yt-dlp/wiki/EJS)。转写另需语音工具 |
| 小宇宙 | 粘贴单集链接，选择完整音频或先试前 10 / 20 分钟 | 需要能访问节目音频，并已配置语音转写 |
| 抖音、微博 | 使用获准下载的本地音视频或字幕 | 此版本未开放直接解析链接 |

**YouTube 导入受阻时**，打开「任务详情」查看原因。遇到 HTTP 429，请按平台提示等待。遇到人机验证，点 **前往 YouTube 验证**。如需使用登录态，可在 **浏览器授权设置** 中选择已验证的浏览器，保存后手动重试。授权是可选的。

原笔记还没有文稿和音轨时，可以直接 **导入本地字幕**，也可以点 **粘贴文稿**，粘贴带时间戳的文字记录，如 `0:00 开场` 和下一行的 `0:05 今天的主题`。点 **保存到原笔记**，原链接和失败记录都会保留。只使用有权处理的素材。详见[平台说明](docs/platforms.md)。

## 整理资料库

打开笔记右侧的 **…** 菜单。点 **置顶** 后，笔记会排在最上方。再次打开菜单可以取消置顶。

- **归档** 会取消置顶，把笔记移到「已归档」。文稿、译文、总结和音轨都会保留。切到「已归档」即可搜索和取消归档。
- **删除笔记** 会先弹窗核对标题。确认删除会清除这条笔记及受管理的音轨。原始文件、备份和已导出的文件不受影响。只想暂时移出列表时，请选归档。
- **任务详情** 集中显示进度、失败原因和导入历史。未完成的任务会有提示点。点 **模型设置** 可查看或更换对应引擎。

## 阅读、回听和导出

- **读原文**　打开「文稿」，在「仅原文」「双语对照」「仅译文」之间切换。资料库搜索可查标题、文稿、译文和总结。文稿内搜索能定位到段落，有音轨时点时间戳即可回听。
- **翻译和精校**　点「双语对照」，选中文、英文或日文，点「生成译文」。需要修正口语和标点时选中文精校。原文单独保留，译文与原文共用时间轴。可以补译缺失段落或查看成功的历史版本。
- **整理总结**　在「AI 总结」中选择深度纪要、行动清单等模板，按需加入自己的要求。可为同一份文稿保留多个版本。总结失败后能单独重试。
- **带走笔记**　点 **导出**，可复制全文，或将当前阅读模式的完整内容保存为 Markdown、SRT、VTT。搜索只改变屏幕显示的段落。纯字幕笔记没有配套音轨。

## 什么时候需要模型

配乐里如果反复识别出同一句短话，EchoNote 会暂停可疑分片，不把它交给模型总结。可先回听音轨，再换语音模型重试。不同人轮流朗读同一句时，文稿会保留独立的时间点。

网页默认关闭自动总结和自动翻译。模型不负责访问平台，换模型无法解决平台限流。

| 想完成的任务 | 在「引擎设置」里怎么选 |
| --- | --- |
| 把声音转成文字 | 在「语音转写」配置本机 whisper.cpp 和多语种模型，或填写兼容语音服务的地址、模型 ID 和密钥。两种方案都需要 FFmpeg 和 ffprobe |
| 生成总结或译文 | 在「文字模型」选择本机 Ollama、OpenAI 兼容服务或 Anthropic。没有 Ollama 可以直接填服务配置 |
| 单独选翻译模型 | 在「翻译」勾选独立配置，填好连接，点「测试逐段翻译」。默认与总结共用文字模型 |

按[模型配置指南](docs/model-guide.md)下载工具和模型，或填写服务信息。测试通过后点「保存配置」。选择云端服务可能产生费用，语音服务会收到音频分片及提示，文字服务会收到相应文稿和上下文。

## 资料库与隐私

| 启动方式 | 地址 | 数据库 |
| --- | --- | --- |
| `bun run preview` | [本机预览](http://127.0.0.1:22604/) | `data/preview/echonote.db` |
| `bun run build` 后执行 `bun run start` | [日常使用](http://127.0.0.1:22600/) | `data/echonote.db` |

两套库独立，切换端口不会自动搬运笔记。更新代码后重新构建。升级旧库前先停止服务，按[备份、恢复及 macOS 启动器说明](docs/release.md)操作。不要让两个实例共用一个数据库。

服务面向可信的单用户电脑，请勿转发到公网。访问平台、远程封面及音轨会联网。默认不读取浏览器登录状态。新密钥默认只保留到服务进程退出，支持的系统可选择密钥库。详见[数据去向](docs/privacy.md)和[安全报告](SECURITY.md)。

## 目录结构

```text
EchoNote/
├── README.md                  使用入口
├── LICENSE                    EchoNote 自有代码的 MIT 许可
├── THIRD_PARTY_NOTICES.md     第三方组件、工具与模型的授权范围
├── licenses/                  依赖版本清单、上游许可和版权原文
├── docs/                      公开的使用、部署、架构、故障排查和发布说明
├── src/                       React 界面、样式和前端请求
├── server/                    本机 API、SQLite、导入和模型适配
├── shared/                    前后端通用类型、校验和阅读逻辑
├── scripts/                   启停、备份、依赖声明与发布检查
├── tests/                     自动化测试和合成示例
├── .github/workflows/         持续集成
└── package.json、bun.lock     版本、命令和依赖锁定
```

本机运行会生成 `data/`、`dist/` 与 `node_modules/`。它们不随源码分发。升级前请单独备份资料库。

## 开发与许可

已在 macOS Apple Silicon 上验证。其他系统请先核对 Bun、外部工具和浏览器路径。开发者可查阅[系统架构与接口](docs/architecture.md)、[贡献指南](CONTRIBUTING.md)及[版本与发布流程](docs/publishing.md)。

EchoNote 自有代码采用 [MIT 许可证](LICENSE)，允许免费使用、修改、再分发和商用。分发副本或实质性部分时须保留版权和许可声明。第三方组件分别适用各自的[原始许可与版权声明](THIRD_PARTY_NOTICES.md)。
