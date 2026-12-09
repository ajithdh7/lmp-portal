#!/usr/bin/env bash
# Starts the API (:4000) and the web dev server (:5173) in the background. Logs go to /tmp/lmp-*.log.
cd "$(dirname "$0")/.."

# UAT: pick up the latest main every time the codespace opens. Only fast-forwards a clean main
# branch, so local edits or other branches are never touched; if the pull fails, the app starts as is.
if [ "${LMP_AUTO_PULL:-1}" = "1" ] && [ "$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" = "main" ]; then
  if [ -z "$(git status --porcelain --untracked-files=no)" ]; then
    before=$(git rev-parse HEAD)
    if timeout 60 git pull --ff-only --quiet origin main; then
      after=$(git rev-parse HEAD)
      if [ "$before" != "$after" ]; then
        echo "Updated to latest main: $(git log -1 --format='%h %s')"
        # Reinstall packages only when the dependency lists changed.
        if ! git diff --quiet "$before" "$after" -- server/package-lock.json web/package-lock.json; then
          echo "Dependencies changed, installing..."
          npm run install:all >/tmp/lmp-install.log 2>&1 || echo "npm install failed, see /tmp/lmp-install.log"
        fi
      else
        echo "Already on latest main: $(git log -1 --format='%h %s')"
      fi
    else
      echo "Could not pull latest main (offline or diverged); starting the current version."
    fi
  else
    echo "Local changes found, skipping auto-update."
  fi
fi
sudo service postgresql start >/dev/null 2>&1 || true
pkill -f "tsx watch src/index.ts" 2>/dev/null || true
pkill -f "node_modules/.bin/vite" 2>/dev/null || true
nohup npm --prefix server run dev > /tmp/lmp-api.log 2>&1 &
nohup npm --prefix web run dev -- --host 0.0.0.0 > /tmp/lmp-web.log 2>&1 &
echo "LMP Portal starting: open the 'LMP Portal' port (5173) in the Ports tab."
echo "Demo sign-in: jyothish@fabtech.ae / Fabtech@2025 (Admin). Logs: /tmp/lmp-api.log, /tmp/lmp-web.log"
