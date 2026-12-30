#!/usr/bin/env bash
set -euo pipefail

# Q1 Host — One-command VPS installer & launcher (Website + Bot Panel + HTTPS)
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

DOMAIN="q1host.duckdns.org"
APP_NAME="q1host"
ENV_FILE="$APP_DIR/.env"
TEMPLATE_FILE="$APP_DIR/.env.vps"
if [[ ! -f "$TEMPLATE_FILE" && -f "$APP_DIR/.env.example" ]]; then
  TEMPLATE_FILE="$APP_DIR/.env.example"
fi

echo "=========================================="
echo "   Q1 Host - تشغيل الموقع ولوحة البوتات"
echo "=========================================="

# Helper to run privileged commands cleanly
SUDO=""
if [[ "$(id -u)" -ne 0 ]] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

# 1) Create .env automatically if missing
if [[ ! -f "$ENV_FILE" ]]; then
  echo "[1/6] إنشاء ملف .env تلقائياً..."
  if [[ -f "$TEMPLATE_FILE" ]]; then
    cp "$TEMPLATE_FILE" "$ENV_FILE"
  else
    cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=3000
APP_URL=https://$DOMAIN
DISCORD_CLIENT_ID=1586100514905530384
DISCORD_CLIENT_SECRET=
GEMINI_API_KEY=
EOF
  fi
  chmod 600 "$ENV_FILE"
else
  echo "[1/6] تم العثور على ملف .env"
fi

# Helper to read/set keys in .env safely without printing secrets
get_env_val() {
  local key="$1"
  grep -E "^${key}=" "$ENV_FILE" | tail -n1 | cut -d'=' -f2- | sed -e 's/^"//' -e 's/"$//' || true
}

set_env_val() {
  local key="$1"
  local val="$2"
  local tmp
  tmp="$(mktemp)"
  grep -v -E "^${key}=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$key" "$val" >> "$tmp"
  mv "$tmp" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}

# Ensure core non-secret values exist
if [[ -z "$(get_env_val APP_URL)" ]]; then
  set_env_val "APP_URL" "https://$DOMAIN"
fi
if [[ -z "$(get_env_val PORT)" ]]; then
  set_env_val "PORT" "3000"
fi
if [[ -z "$(get_env_val NODE_ENV)" ]]; then
  set_env_val "NODE_ENV" "production"
fi
if [[ -z "$(get_env_val DISCORD_CLIENT_ID)" ]]; then
  set_env_val "DISCORD_CLIENT_ID" "1586100514905530384"
fi

# Prompt interactively once if DISCORD_CLIENT_SECRET is empty
CURRENT_SECRET="$(get_env_val DISCORD_CLIENT_SECRET)"
if [[ -z "$CURRENT_SECRET" || "$CURRENT_SECRET" == "PUT_YOUR_DISCORD_CLIENT_SECRET_HERE" ]]; then
  echo ""
  echo ">>> مطلوب لمرة واحدة فقط: DISCORD_CLIENT_SECRET"
  echo "    يمكنك نسخه من: https://discord.com/developers/applications/1586100514905530384/oauth2"
  read -r -s -p "    الصق DISCORD_CLIENT_SECRET ثم اضغط Enter: " INPUT_SECRET
  echo ""
  if [[ -n "$INPUT_SECRET" ]]; then
    set_env_val "DISCORD_CLIENT_SECRET" "$INPUT_SECRET"
    echo "    تم حفظ DISCORD_CLIENT_SECRET في .env بنجاح."
  else
    echo "    تنبيه: تم تخطي DISCORD_CLIENT_SECRET — تسجيل الدخول بديسكورد لن يعمل حتى تضيفه في .env"
  fi
fi

# Optional Gemini key prompt on first setup
CURRENT_GEMINI="$(get_env_val GEMINI_API_KEY)"
if [[ -z "$CURRENT_GEMINI" || "$CURRENT_GEMINI" == "MY_GEMINI_API_KEY" ]]; then
  read -r -s -p "    (اختياري) الصق GEMINI_API_KEY لتفعيل التشخيص بالذكاء الاصطناعي أو اضغط Enter للتخطي: " INPUT_GEMINI
  echo ""
  if [[ -n "$INPUT_GEMINI" ]]; then
    set_env_val "GEMINI_API_KEY" "$INPUT_GEMINI"
    echo "    تم حفظ GEMINI_API_KEY في .env بنجاح."
  fi
fi

# 2) Ensure Node.js 20+ is installed (Ubuntu/Debian auto-install)
echo "[2/6] التحقق من Node.js..."
if ! command -v node >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1 && [[ "$(id -u)" -eq 0 || -n "$SUDO" ]]; then
    echo "    تثبيت Node.js 22..."
    curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO -E bash -
    $SUDO apt-get install -y nodejs
  else
    echo "خطأ: Node.js غير مثبت. ثبّت Node.js 20 أو 22 ثم أعد تشغيل ./start.sh"
    exit 1
  fi
fi
echo "    Node: $(node -v)"

# 3) Ensure PM2 is installed
echo "[3/6] التحقق من PM2..."
if ! command -v pm2 >/dev/null 2>&1; then
  $SUDO npm install -g pm2
fi

# 4) Install dependencies & build frontend
echo "[4/6] تثبيت الحزم وبناء الموقع..."
npm install --legacy-peer-deps
npm run build

# 5) Start or restart Q1 Host via PM2 (24/7)
echo "[5/6] تشغيل الموقع ولوحة البوتات عبر PM2..."
if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  pm2 restart "$APP_NAME" --update-env
else
  pm2 start "$APP_DIR/ecosystem.config.cjs"
fi
pm2 save >/dev/null 2>&1 || true

# 6) Configure Caddy HTTPS automatically if installed
echo "[6/6] التحقق من Caddy (HTTPS لـ $DOMAIN)..."
if command -v caddy >/dev/null 2>&1 && [[ -f "$APP_DIR/Caddyfile" ]]; then
  if [[ "$(id -u)" -eq 0 || -n "$SUDO" ]]; then
    $SUDO cp "$APP_DIR/Caddyfile" /etc/caddy/Caddyfile
    if command -v systemctl >/dev/null 2>&1; then
      $SUDO systemctl enable caddy >/dev/null 2>&1 || true
      $SUDO systemctl reload caddy || $SUDO systemctl restart caddy || true
    fi
    echo "    تم تفعيل Caddy بنجاح لـ https://$DOMAIN"
  fi
else
  echo "    ملاحظة: Caddy غير مثبت حالياً (يمكنك تثبيته عبر: sudo apt install -y caddy)"
fi

echo ""
echo "=========================================="
echo "   تم تشغيل Q1 Host بنجاح!"
echo "   الرابط: https://$DOMAIN"
echo "   الحالة: pm2 status"
echo "   السجلات: pm2 logs $APP_NAME"
echo "   الإيقاف: ./stop.sh"
echo "   تأكد من إضافة رابط التحويل في ديسكورد:"
echo "   https://$DOMAIN/auth/callback"
echo "=========================================="
