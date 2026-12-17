# 参与贡献

使用 Bun 1.3.11。安装依赖后，在独立工作目录内执行以下命令。

```sh
bun run typecheck
bun run test
bun run build
bun run test:site
bun run test:preview
bun tests/reader-e2e.ts
bun tests/library-e2e.ts
bun tests/pdf-e2e.ts
bun run release:check
```

默认测试使用临时数据库和模拟平台、模型。若已安装 yt-dlp，会另用本机 HTTP 服务验证字幕成功和限流响应。不需要真实账号和凭据。完整媒体用例需要 FFmpeg 和 ffprobe。浏览器测试使用本机 Chromium，可通过 CHROME_PATH 指定可执行文件。PDF 测试会下载三份合成示例，安装 Poppler 的 pdftotext 和中文字体后还会核对 PDF 正文。预览构建会刷新 dist/preview，运行测试时请使用独立工作目录。截图在 tests/artifacts/preview，不要提交含真实笔记的截图。

平台集成只用授权样本。先设置 ECHONOTE_SAMPLE_URL，再运行 `bun run test:live`。此命令会访问真实站点。YouTube 单项诊断可用 `bun run check:youtube '授权链接'`，默认不读取浏览器 Cookie，下载音频需另加 --audio。

新增来源时一起提交域名范围、权限说明、短字幕和错误分类测试。新增模型协议时覆盖缺字段、切换地址、任务中断和结果格式。说明改动、复现方法、隐私影响和撤回方式。提交前检查个人路径、素材许可、令牌、截图和测试数据。

## 依赖和授权

更新 Bun 依赖时同时提交锁文件和第三方声明。安装锁定版本后运行 `bun scripts/notices.ts --online`，核对可选平台包，再运行 `bun scripts/attributions.ts` 生成随附许可文本。核对来源、版本、版权和 NOTICE 文件。涉及外部程序、模型或素材时说明获取方式和使用条件。请只提交有权公开的代码和合成样本。

提交前使用保护隐私的 Git 署名邮箱。独立公开仓库可安装推送检查，详见[版本与发布](docs/publishing.md)。
