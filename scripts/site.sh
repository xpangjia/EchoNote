#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
ROOT="$(pwd -P)"
export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
export PORT="${PORT:-22600}" HOST=127.0.0.1
[[ "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] && (( PORT <= 65535 )) || { echo '端口无效'; exit 2; }
run="$ROOT/data/run"
mkdir -p "$run"
state="$run/$PORT.pid"
log="$run/$PORT.log"
site="http://127.0.0.1:$PORT/"
entry="$ROOT/server/index.ts"
dist="dist/client"
build="build"
mode="--daily"
if [[ "$PORT" == 22604 ]]; then
  dist="dist/preview"
  mode="--preview"
  build="build:preview"
fi
owned() {
  [[ -f "$state" ]] && read -r pid marker < "$state" &&
    [[ "$pid" =~ ^[1-9][0-9]+$ && "$marker" =~ ^[a-f0-9-]{36}$ ]] &&
    [[ "$(ps -ww -p "$pid" -o command= 2>/dev/null)" == *" $entry $mode --instance=$marker" ]]
}
healthy() {
  curl --noproxy '*' -fsS --max-time 3 "${site}api/ready" 2>/dev/null | grep -q '"service":"echonote"'
}
if [[ "${1:-status}" == status ]]; then
  if owned && healthy; then echo "运行中 $site"; exit 0; fi
  echo '无本脚本管理的活动服务'; exit 1
fi
mkdir "$state.lock" 2>/dev/null || { echo '启动或停止正在进行，请稍后再试'; exit 1; }
trap 'rmdir "$state.lock"' EXIT
case "$1" in
  start)
    if owned; then
      healthy || { echo "进程存在，服务未就绪。请查看 $log"; exit 1; }
      echo "运行中 $site"; exit 0
    fi
    if bun -e 'try { const t=Bun.listen({hostname:"127.0.0.1",port:+process.env.PORT,socket:{data(){}}});t.stop(true); } catch {process.exit(1)}'; then :
    else echo "端口 $PORT 已占用，未更改现有进程"; exit 1; fi
    if [[ ! -f "$dist/index.html" ]]; then bun run "$build" >>"$log" 2>&1; fi
    marker="$(bun -e 'console.log(crypto.randomUUID())')"
    nohup bun "$entry" "$mode" "--instance=$marker" </dev/null >>"$log" 2>&1 &
    echo "$! $marker" > "$state"
    for _ in {1..60}; do
      sleep 0.25
      if owned && healthy && owned; then echo "已启动 $site"; exit 0; fi
      kill -0 "$pid" 2>/dev/null || break
    done
    if ! owned; then rm -f "$state"; fi
    echo "未能确认启动，请查看 $log"; exit 1
    ;;
  stop)
    if ! owned; then echo '无本脚本管理的进程，未执行停止操作'; exit 0; fi
    kill -TERM "$pid"
    for _ in {1..40}; do
      if ! owned; then rm -f "$state"; echo '已停止'; exit 0; fi
      sleep 0.25
    done
    echo "进程未退出，保留现场。请查看 $log"; exit 1
    ;;
  *) echo "用法: bash scripts/site.sh start|status|stop"; exit 2 ;;
esac
