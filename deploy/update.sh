#!/bin/bash
# サーバー上で最新版に更新する: sudo -u roomba /opt/roomba-arena/deploy/update.sh
# 接続先は「このページと同じホストの /ws」(http なら ws://、https なら wss://)
set -euo pipefail
cd /opt/roomba-arena
git pull --ff-only
npm ci --no-audit --no-fund
VITE_SERVER_URL="${VITE_SERVER_URL:-same-origin}" npm run build
echo "ビルド完了。サーバーを再起動してください: sudo systemctl restart roomba-arena"
