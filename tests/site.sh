#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
export ECHONOTE_DB_PATH="$tmp/echonote.db"
port() {
  bun -e 'const s = Bun.serve({port:0,hostname:"127.0.0.1",fetch(){return new Response()}}); console.log(s.port);s.stop(true)'
}
export PORT="$(port)"
trap 'bash scripts/site.sh stop >/dev/null; rm -rf "$tmp"' EXIT
bash scripts/site.sh start
bash scripts/site.sh status
other="$(port)"
if PORT="$other" bash scripts/site.sh start; then PORT="$other" bash scripts/site.sh stop; exit 1; fi
bash scripts/site.sh start
curl --noproxy '*' -fsS "http://127.0.0.1:$PORT/" | grep -qi doctype
bash scripts/site.sh stop
if bash scripts/site.sh status; then exit 1; fi
bun -e 'const s=Bun.serve({port:0,hostname:"127.0.0.1",fetch(){return new Response("fixture")}});await Bun.write(process.argv[1],String(s.port));' "$tmp/foreign" &
fixture=$!
trap 'kill "$fixture" 2>/dev/null || true; rm -rf "$tmp"' EXIT
for _ in {1..50}; do [[ -s "$tmp/foreign" ]] && break; sleep 0.1; done
export PORT="$(cat "$tmp/foreign")"
if bash scripts/site.sh start; then exit 1; fi
bash scripts/site.sh stop
[[ "$(curl --noproxy '*' -fsS "http://127.0.0.1:$PORT/")" == fixture ]]
echo "PASS 独立库、重复启动、停止及外部进程保护"
