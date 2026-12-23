#!/bin/bash
# 在 macOS 上一键采集 Chrome for Testing 152.0.7977.83 的真实指纹基线。
# 用法：把整段命令粘进 Terminal（或保存后 bash run_mac.sh）
set -euo pipefail
RAW="https://cdn.jsdelivr.net/gh/juechi073-ai/macos-baseline@07c9e392e4fbdd95c5180b54f7252c015df4a330/tools/macos_baseline"
ARCH="$(uname -m)"
if [ "$ARCH" = "arm64" ]; then PKG="mac-arm64"; else PKG="mac-x64"; fi
OSVER="$(sw_vers -productVersion 2>/dev/null || echo unknown)"
WORK="/tmp/fp_probe_$$"
mkdir -p "$WORK"
echo "[1/4] arch=$ARCH macos=$OSVER work=$WORK"
curl -fL --retry 3 --retry-delay 2 -o "$WORK/probe.html" "$RAW/probe_download.html"
curl -fL --retry 3 --retry-delay 2 -o "$WORK/chrome.zip" \
  "https://storage.googleapis.com/chrome-for-testing-public/152.0.7977.83/${PKG}/chrome-${PKG}.zip"
unzip -q -o "$WORK/chrome.zip" -d "$WORK"
CHROME="$WORK/chrome-${PKG}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
CHROMEVER="$("$CHROME" --version 2>/dev/null || echo unknown)"
echo "[2/4] $CHROMEVER"
sed -i '' -e "s/__OSVER__/${OSVER}/g" -e "s/__ARCH__/${ARCH}/g" -e "s/__CHROMEVER__/$(echo "$CHROMEVER" | sed 's/[\/&]/\\&/g')/g" "$WORK/probe.html"
xattr -dr com.apple.quarantine "$WORK/chrome-${PKG}" 2>/dev/null || true
mkdir -p "$HOME/Downloads"
rm -f "$HOME/Downloads/macos-chrome152-IN.json" "$HOME/Downloads/macos-chrome152-VN.json"
UA="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36"

run_gui() {
  local tag="$1" lang="$2" tz="$3"
  echo "[3/4] launching real Chrome ($tag lang=$lang tz=$tz)..."
  TZ="$tz" LANG="$lang" "$CHROME" \
    --no-first-run --no-default-browser-check --disable-first-run-ui \
    --user-data-dir="$WORK/profile-$tag" \
    --window-size=1512,982 \
    --user-agent="$UA" \
    --lang="$lang" \
    "file://$WORK/probe.html#$tag" >"$WORK/chrome-$tag.log" 2>&1 &
  local pid=$!
  for i in $(seq 1 60); do
    if [ -f "$HOME/Downloads/$tag.json" ]; then
      echo "downloaded $HOME/Downloads/$tag.json"
      break
    fi
    sleep 1
  done
  if [ ! -f "$HOME/Downloads/$tag.json" ]; then
    echo "WARN: gui download timeout, trying headless dump-dom fallback..."
    "$CHROME" --headless=new --no-first-run --no-default-browser-check \
      --user-data-dir="$WORK/profile-headless-$tag" --window-size=1512,982 \
      --user-agent="$UA" --lang="$lang" --dump-dom "file://$WORK/probe.html#$tag" > "$WORK/dom-$tag.html" 2>/dev/null || true
    B64="$(sed -n 's/.*BEGIN_B64\([A-Za-z0-9+/=]*\)END_B64.*/\1/p' "$WORK/dom-$tag.html" | head -1)"
    if [ -n "$B64" ]; then
      printf '%s' "$B64" | base64 -D > "$HOME/Downloads/$tag.json" 2>/dev/null || \
      printf '%s' "$B64" | base64 -d > "$HOME/Downloads/$tag.json"
    fi
  fi
  kill "$pid" 2>/dev/null || true
  sleep 1
}

run_gui "macos-chrome152-IN" "en-IN" "Asia/Kolkata"
run_gui "macos-chrome152-VN" "vi-VN" "Asia/Ho_Chi_Minh"

echo "[4/4] result files:"
ls -l "$HOME/Downloads/macos-chrome152-"*.json 2>/dev/null || echo "NO RESULT FILES"
if [ -f "$HOME/Downloads/macos-chrome152-IN.json" ]; then
  echo "--- head of IN baseline ---"
  head -c 600 "$HOME/Downloads/macos-chrome152-IN.json"; echo
fi
# 同时复制一份到桌面，方便 ToDesk 文件传输
cp "$HOME/Downloads/macos-chrome152-IN.json" "$HOME/Desktop/macos-chrome152-IN.json" 2>/dev/null || true
cp "$HOME/Downloads/macos-chrome152-VN.json" "$HOME/Desktop/macos-chrome152-VN.json" 2>/dev/null || true
echo "DONE"
