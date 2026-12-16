# 版本与发布

EchoNote 的首个公开版本是 **1.0.0**。此版本起遵循[语义化版本](https://semver.org/lang/zh-CN/)。兼容性覆盖公开的 HTTP 接口、导出格式与已声明支持的资料库升级路径。

| 变更 | package.json 示例 | Git 标签 |
| --- | --- | --- |
| 首次稳定发布 | 1.0.0 | v1.0.0 |
| 兼容的错误修复 | 1.0.1 | v1.0.1 |
| 向后兼容的新功能 | 1.1.0 | v1.1.0 |
| 不兼容的接口或数据变更 | 2.0.0 | v2.0.0 |
| 预发布 | 1.1.0-rc.1 | v1.1.0-rc.1 |

预发布后缀支持 `alpha.N`、`beta.N`、`rc.N`，N 从 1 开始。正式版不带后缀。已公开的标签和附件保持不变，修订后使用新版本。应用的独立预览库与版本号无关。

## 1. 确认范围

只在包含本项目 `package.json` 的根目录执行发布命令。先修改 `package.json` 中的 `version` 和 README 顶部的版本标记。记录面向用户的功能变化、兼容性、备份及已知限制。

[scripts/public-files.ts](../scripts/public-files.ts) 是公开文件清单。`.` 组列出根文件，其余按顶层目录逐个列出相对路径。没有目录通配。新目录要增加分组，新文件要列出完整的相对路径。未经登记的文件不会进入源码包。两个未开放的平台适配器只生成禁用接口。

逐项复核新增内容的来源、授权、个人信息与截图。禁止加入配置、密钥、浏览器数据、数据库、用户媒体、模型、开发记录和未审核的二进制文件。只有审核过摘要的示例截图可进入归档。只使用根目录内的普通文件。不可借助软链接、硬链接、上级目录或子模块引入文件。

## 2. 生成并验证源码

```sh
bun install --frozen-lockfile
bun run release:check
bun run typecheck
bun run test
bun run build
bun run test:site
bun run test:preview
bun tests/reader-e2e.ts
bun tests/library-e2e.ts
bun run release:pack
```

在独立工作目录执行浏览器测试，避免覆盖使用中的预览网页。检查命令输出公开路径和 SHA-256 摘要。它会校验依赖声明、许可证、文件边界和常见凭据格式，并重新读取生成的归档。自动扫描不能识别所有个人信息，人工复核仍须覆盖代码、样例、日志和截图。

成品位于 `output/release/EchoNote-<版本>-source.tar.gz`，旁边有同名 `.sha256` 文件。遇到同名成品会停止。以下命令以 1.0.0 为例，在空目录解压后重跑安装与测试。

```sh
cd output/release
shasum -a 256 -c EchoNote-1.0.0-source.tar.gz.sha256
review=$(mktemp -d)
tar -xzf EchoNote-1.0.0-source.tar.gz -C "$review"
cd "$review/EchoNote-1.0.0-source"
shasum -a 256 -c SHA256SUMS
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run build
```

## 3. 检查将要推送的仓库

首次发布只用核对过的归档内容建立独立仓库。后续版本从该仓库的公开历史继续，只同步核准文件。不要推送私人开发仓库、整个工作目录、父目录、旧分支或备份。只暂存清单内的路径，核对每次变更与删除列表。使用已配置的 GitHub 隐私邮箱或本机专用署名。

在独立仓库完成本地提交后，执行以下命令。每个新克隆都要单独启用钩子。安装脚本不会覆盖其他钩子。若 Git 采用自定义 hooksPath，确认它确实调用本仓库的钩子。

```sh
bun run release:guard
bun run release:audit
git hook run pre-push
git status --short
```

推送检查会扫描完整历史、文件路径、文件内容、提交与标签信息，包括已删除的文件。发现可疑信息时停止，定位并移除泄露内容。密钥若已暴露，应先撤销或轮换。Git 钩子只对调用它的本地 Git 操作生效。网页上传和手动绕过钩子的操作不受保护。不要以 CI 替代本地检查。

## 4. 发布

确认工作区干净并核对目标仓库与可见性。在通过检查的提交上创建与版本相同的附注标签，如 `git tag -a v1.0.0 -m "EchoNote 1.0.0"`。再次检查标签及历史，只推送核对过的分支和对应标签。CI 使用只读权限，检查版本一致性、构建和测试。CI 不会自动公开仓库或创建 Release。

待检查通过，在对应标签创建 Release，附上已核对的源码包和外部校验文件，填写变更说明与[升级步骤](release.md)。预发布标记为 Pre-release。发布后下载附件并复验。出现问题时保留原版本记录，发布修复版并说明回退方法。
