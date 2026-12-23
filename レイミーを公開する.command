#!/bin/bash
# レイミーを一時的にネットに公開する。このウィンドウを閉じると公開も止まる。
# 開き直すとURLが変わるので、提出したあとは閉じないこと。
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
LOG="${TMPDIR:-/tmp}/reimy-tunnel.log"
: > "$LOG"
trap 'kill $(jobs -p) 2>/dev/null' EXIT
# スリープを防ぐ（ふたを閉じるとスリープするので、開けたままにする）
caffeinate -dis &
# サーバー。もし落ちても、すぐ起動し直す
( while true; do PORT=8080 node server.js; sleep 1; done ) &
sleep 2
cloudflared tunnel --no-autoupdate --url http://localhost:8080 --logfile "$LOG" >/dev/null 2>&1 &
TUNNEL=$!
for i in $(seq 1 40); do
  URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG" | head -1)
  [ -n "$URL" ] && break
  sleep 1
done
echo "$URL" > "${TMPDIR:-/tmp}/reimy-url.txt"
echo
echo "================================================"
echo " 提出するURL： $URL/demo.html"
echo " スマホ2台用： $URL"
echo " このウィンドウは閉じないで！ 閉じるとURLが使えなくなります"
echo "================================================"
wait "$TUNNEL"
echo "公開が止まりました"
