#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
export NEXT_TELEMETRY_DISABLED=1
if ! command -v npm >/dev/null; then
  echo '请先安装 Node.js 24 和 npm'
  exit 1
fi
if [[ ! -x node_modules/.bin/next ]]; then
  npm ci --no-audit --no-fund
fi
if [[ ! -f out/index.html ]]; then
  npm run build
fi
echo '在浏览器中打开 http://127.0.0.1:4317/ ，按 Ctrl+C 停止'
npm start

