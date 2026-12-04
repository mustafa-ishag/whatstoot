#!/bin/bash
# =============================================
# WhatsToot — تحديث السيرفر
# الاستخدام (كـ root):  bash /opt/whatstoot/deploy/update.sh [branch]
#
# 1. نسخة احتياطية لقاعدة البيانات
# 2. سحب آخر نسخة من GitHub
# 3. تثبيت الحزم وبناء واجهة React
# 4. تثبيت حماية systemd + فحص الصحة الخارجي + منع إعادة التشغيل من التحديثات التلقائية
# 5. إعادة تشغيل واحدة نظيفة للخدمة والتحقق من صحتها
# =============================================
set -euo pipefail

APP_DIR=/opt/whatstoot
APP_USER=whatstoot
SERVICE=whatstoot
BRANCH="${1:-main}"

cd "$APP_DIR"
echo "▶ تحديث WhatsToot من الفرع: $BRANCH"

# 1) نسخة احتياطية متسقة لقاعدة البيانات (تعمل والخدمة شغالة)
BACKUP_DIR="$APP_DIR/storage/backups"
mkdir -p "$BACKUP_DIR"
STAMP=$(date +%Y-%m-%d_%H%M%S)
sudo -u "$APP_USER" node -e "
const Database = require('better-sqlite3');
const db = new Database('database/bot.sqlite', { readonly: true });
db.backup('$BACKUP_DIR/bot_before-update_$STAMP.sqlite').then(() => { console.log('✅ نسخة احتياطية: bot_before-update_$STAMP.sqlite'); process.exit(0); })
  .catch(e => { console.error('❌ فشل النسخ الاحتياطي:', e.message); process.exit(1); });
"

# 2) سحب الكود
sudo -u "$APP_USER" git fetch origin
sudo -u "$APP_USER" git checkout -B "$BRANCH" "origin/$BRANCH"
echo "✅ الكود: $(sudo -u "$APP_USER" git log --oneline -1)"

# 3) الحزم وبناء الواجهة
sudo -u "$APP_USER" npm ci --omit=dev --no-audit --no-fund
sudo -u "$APP_USER" npm --prefix client ci --no-audit --no-fund
sudo -u "$APP_USER" npm --prefix client run build
echo "✅ تم بناء واجهة React"

# 4) حماية الخدمة
install -d /etc/systemd/system/whatstoot.service.d
install -m 644 deploy/systemd/whatstoot.service.d/override.conf /etc/systemd/system/whatstoot.service.d/override.conf
install -m 644 deploy/systemd/whatstoot-healthcheck.service /etc/systemd/system/whatstoot-healthcheck.service
install -m 644 deploy/systemd/whatstoot-healthcheck.timer /etc/systemd/system/whatstoot-healthcheck.timer
if [ -d /etc/needrestart/conf.d ]; then
    install -m 644 deploy/needrestart-whatstoot.conf /etc/needrestart/conf.d/whatstoot.conf
fi
systemctl daemon-reload
systemctl enable --now whatstoot-healthcheck.timer >/dev/null
echo "✅ حماية systemd + فحص الصحة كل دقيقتين"

# 5) إعادة تشغيل واحدة والتحقق
systemctl restart "$SERVICE"
for i in $(seq 1 30); do
    if curl -fsS -m 5 -o /dev/null "http://127.0.0.1:3000/api/health"; then
        echo "✅ الخدمة تعمل وتستجيب"
        exit 0
    fi
    sleep 2
done
echo "❌ الخدمة لا تستجيب بعد إعادة التشغيل — راجع: journalctl -u $SERVICE -n 100"
exit 1
