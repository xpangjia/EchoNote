# 备份、迁移与回退

## 迁移前

1. 确认原版本及资料库位置。日常版为 data，独立预览为 data/preview。若设置过 ECHONOTE_DB_PATH，请先确认实际文件。工具要求文件名为 echonote.db。
2. 关闭当前服务并保留一份私密的原目录副本，含数据库、WAL 和音轨。旧版设置中可能存在旧密钥，不要公开副本。新旧版本不要同时访问同一资料库。
3. 以下示例备份日常库。备份预览库时，将第一条命令的 `data` 改成 `data/preview`。在项目根目录运行，使用尚不存在的目标目录。确认磁盘空间足够。便携备份包含数据库、归档文件夹、受管理的引用音轨和主动保留的视频副本。清除服务配置、临时音轨地址和可能含有敏感数据的运行消息，保留原始链接、封面、正文和历史稿件。

```sh
bun scripts/library.ts backup data echonote-backup
bun scripts/library.ts verify echonote-backup
bun scripts/library.ts restore echonote-backup echonote-restored
bun run build
ECHONOTE_DB_PATH="$PWD/echonote-restored/echonote.db" PORT=22607 bun run start
```

打开 [恢复验证库](http://127.0.0.1:22607/)，核对条目数、归档文件夹和视频副本、首尾段落、时间戳、回听、历史版本和双语字幕导出。恢复后需要重新配置模型。验证通过再切换。校验包含文件 SHA-256、路径、SQLite 完整性和外键。备份未加密或签名，勿接收不可信备份。不要改名内部文件或添加 Finder 隐藏文件。

## 回退与卸载

停服务，另存当前库，使用前一版本和升级前对应的备份在新目录验证。保持旧版本要求的文件布局。不要用旧程序覆盖升级后的库。确认切回后再清理临时目录。卸载前移除不再使用的系统密钥，确认备份可恢复。源码、依赖、导出文件和个人数据各自独立。

## 本地启动器

已完成安装和生产构建的 macOS 目录可执行以下命令。示例端口使用日常库，不要与另一个进程共用。在管理脚本和启动器中指定 22604 时会使用独立预览库和预览构建。

```sh
bash scripts/desktop-macos.sh "$PWD" "$HOME/Desktop/EchoNote.app" 22600
bash scripts/desktop-macos.sh --check "$PWD" "$HOME/Desktop/EchoNote.app" 22600
```

双击启动器可以选择打开浏览器或停止脚本管理的服务。项目路径写在启动器中，移动后需重新生成。该工具依赖本机 Bun 和项目文件，未做发行签名、公证或独立运行时封装。
