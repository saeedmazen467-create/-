#!/usr/bin/env bash
set -euo pipefail

APP_NAME="q1host"
if command -v pm2 >/dev/null 2>&1; then
  pm2 stop "$APP_NAME" || true
  echo "تم إيقاف $APP_NAME."
else
  echo "PM2 غير مثبت."
fi
