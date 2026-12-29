# دليل تشغيل Q1 Host بضغطة واحدة على VPS خاص (`q1host.duckdns.org`)

- **الدومين**: `https://q1host.duckdns.org`
- **عنوان IP للـ VPS**: `82.47.102.223`
- **البورت الداخلي**: `3000`

> ملاحظة أمنية: تم إخفاء جزء من رمز DuckDNS في لقطة الشاشة، يُفضّل تجديده (Recreate Token) من لوحة DuckDNS وعدم مشاركته مع أي شخص.

---

## التشغيل السريع (زر واحد / أمر واحد)

### على سيرفر Linux (Ubuntu / Debian)
ارفع ملفات المشروع إلى `/var/www/q1host`، ثم نفّذ أمراً واحداً فقط:

```bash
cd /var/www/q1host
chmod +x start.sh stop.sh
./start.sh
```

ما الذي يفعله `start.sh` تلقائياً؟
1. ينشئ ملف `.env` تلقائياً من `.env.vps` (إذا لم يكن موجوداً).
2. يطلب منك لمرة واحدة فقط إدخال `DISCORD_CLIENT_SECRET` (و`GEMINI_API_KEY` اختيارياً) ويحفظهما بأمان داخل `.env` بصلاحية `600`.
3. يتحقق من تثبيت Node.js 22 وPM2 ويثبّتهما تلقائياً إذا لم يكونا موجودين.
4. ينفّذ `npm install` و`npm run build`.
5. يشغّل الموقع ولوحة البوتات 24/7 عبر PM2 (`ecosystem.config.cjs`) ويحفظ الإعدادات.
6. ينسخ `Caddyfile` إلى `/etc/caddy/Caddyfile` ويعيد تحميل Caddy لتفعيل شهادة HTTPS لـ `https://q1host.duckdns.org` (إذا كان Caddy مثبتاً).

لإيقاف الموقع:
```bash
./stop.sh
```

لإعادة التشغيل أو رؤية السجلات:
```bash
pm2 status
pm2 logs q1host
```

### على Windows (تشغيل بضغطة مزدوجة)
انقر مرتين على ملف **`start.bat`**. سيقوم تلقائياً بإنشاء `.env`، طلب `DISCORD_CLIENT_SECRET` لمرة واحدة، تثبيت الحزم، بناء الموقع، وتشغيل السيرفر مع فتح المتصفح.

> ملاحظة مهمة على Windows عند التشغيل المحلي بدون HTTPS: غيّر `APP_URL` داخل `.env` إلى `http://localhost:3000` وأضف `http://localhost:3000/auth/callback` في إعدادات ديسكورد.

---

## تجهيز الجدار الناري وCaddy (أول مرة فقط على Ubuntu/Debian)

```bash
sudo apt update
sudo apt install -y caddy
sudo ufw allow OpenSSH
sudo ufw allow 80
sudo ufw allow 443
sudo ufw enable
```

---

## إضافة رابط التحويل في Discord Developer Portal

افتح إعدادات OAuth2 لتطبيقك في ديسكورد:
`https://discord.com/developers/applications/1586100514905530384/oauth2`

أضف الرابط التالي في **Redirects** ثم اضغط **Save Changes**:

```text
https://q1host.duckdns.org/auth/callback
```

---

## ملف `.env`
تم تجهيز قالب جاهز في **`.env.vps`** (و**`.env.example`**) بدون أي مفاتيح سرية مدمجة:

```env
NODE_ENV=production
PORT=3000
APP_URL=https://q1host.duckdns.org
DISCORD_CLIENT_ID=1586100514905530384
DISCORD_CLIENT_SECRET=
GEMINI_API_KEY=
```

> يتم حفظ جميع البيانات (المستخدمين، الاشتراكات، البوتات، الملفات، الأكواد، صلاحيات المطورين) داخل مجلد `data/store.json` وتبقى محفوظة عند التحديث أو إعادة التشغيل.
