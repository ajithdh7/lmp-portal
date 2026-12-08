#!/usr/bin/env bash
# Starts the API (:4000) and the web dev server (:5173) in the background. Logs go to /tmp/lmp-*.log.
cd "$(dirname "$0")/.."
sudo service postgresql start >/dev/null 2>&1 || true
pkill -f "tsx watch src/index.ts" 2>/dev/null || true
pkill -f "node_modules/.bin/vite" 2>/dev/null || true
nohup npm --prefix server run dev > /tmp/lmp-api.log 2>&1 &
nohup npm --prefix web run dev -- --host 0.0.0.0 > /tmp/lmp-web.log 2>&1 &
echo "LMP Portal starting: open the 'LMP Portal' port (5173) in the Ports tab."
echo "Demo sign-in: jyothish@fabtech.ae / Fabtech@2025 (Admin). Logs: /tmp/lmp-api.log, /tmp/lmp-web.log"
