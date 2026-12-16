#!/bin/bash
# Generate a launcher for this checkout only. Nothing runs until the user opens the app.
set -euo pipefail

usage() {
  cat <<'HELP'
生成本机启动器
  /bin/bash scripts/desktop-macos.sh "$PWD" "$HOME/Desktop/EchoNote.app" [端口]
只检查已有启动器
  /bin/bash scripts/desktop-macos.sh --check "$PWD" "$HOME/Desktop/EchoNote.app" [端口]

默认端口为 22600，选择 22604 使用独立预览库。请先准备好项目依赖，输出目录须已存在。
双击启动器，选择「启动并打开」用默认浏览器访问本机网页，或选择「停止服务」。
启动器只引用本机项目，不包含应用代码、模型或数据库。移动项目后请重新生成。
HELP
}

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

check_only=0
case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  --check) check_only=1; shift ;;
esac
if (( $# < 2 || $# > 3 )); then usage >&2; exit 2; fi
[[ "$(uname -s)" == Darwin ]] || fail "需要 macOS 自带的 AppleScript 工具。"

project=$(cd -P -- "$1" && pwd -P) || fail "找不到项目目录。"
site="$project/scripts/site.sh"
[[ -f "$site" && -r "$site" ]] || fail "无法读取 $site"
[[ "$site" != *[[:cntrl:]]* ]] || fail "项目路径不能含控制字符。"
[[ "$2" == *.app ]] || fail "输出路径须以 .app 结尾。"
destination=$(cd -P -- "$(dirname "$2")" && pwd -P) || fail "找不到输出目录。"
bundle="$destination/$(basename "$2")"
port=22600
if (( $# == 3 )); then port="$3"; fi
[[ "$port" =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) || fail "端口应为 1 到 65535 的整数。"

address="http://127.0.0.1:$port/"
# AppleScript literals and shell arguments require different escaping.
literal=$(printf '%s' "$site" | sed 's/\\/\\\\/g; s/"/\\"/g')
command_prefix="PORT=$port /bin/bash "

check_launcher() {
  local contents="$1/Contents" actual
  [[ -x "$contents/MacOS/applet" && -s "$contents/Resources/Scripts/main.scpt" ]] ||
    fail "缺少应用入口或 AppleScript 文件。"
  /usr/bin/plutil -lint -s "$contents/Info.plist"
  [[ "$(/usr/bin/plutil -extract CFBundlePackageType raw "$contents/Info.plist")" == APPL ]] ||
    fail "应用类型不正确。"
  actual=$(/usr/bin/osadecompile "$contents/Resources/Scripts/main.scpt")
  for token in "$literal" "$command_prefix" "$address" 'quoted form of siteFile' \
    'siteCommand & " start"' 'siteCommand & " stop"' '/usr/bin/open '; do
    [[ "$actual" == *"$token"* ]] || fail "启动器与指定的项目、端口或操作不匹配。"
  done
}

if (( check_only )); then
  check_launcher "$bundle"
else
  [[ ! -e "$bundle" && ! -L "$bundle" ]] || fail "目标已存在，请另选文件名。"
  stage=$(/usr/bin/mktemp -d "$destination/.echonote-launcher.XXXXXXXX")
  trap '/bin/rm -r "$stage"' EXIT
  /usr/bin/osacompile -o "$stage/EchoNote.app" <<APPLESCRIPT
on run
    set siteFile to "$literal"
    set siteCommand to "$command_prefix" & quoted form of siteFile
    set localAddress to "$address"
    try
        set actionChoice to button returned of (display dialog "EchoNote 本机服务" & return & localAddress buttons {"取消", "停止服务", "启动并打开"} default button "启动并打开" cancel button "取消" with title "EchoNote")
        if actionChoice is "启动并打开" then
            do shell script siteCommand & " start"
            do shell script "/usr/bin/open " & quoted form of localAddress
        else if actionChoice is "停止服务" then
            do shell script siteCommand & " stop"
            display dialog "本机服务已停止。" buttons {"好"} default button "好" with title "EchoNote"
        end if
    on error errorText number errorCode
        if errorCode is not -128 then display alert "EchoNote 操作失败" message errorText as critical
    end try
end run
APPLESCRIPT
  check_launcher "$stage/EchoNote.app"
  /bin/mv "$stage/EchoNote.app" "$bundle"
fi
printf '已检查启动器 %s\n本机地址 %s\n' "$bundle" "$address"
