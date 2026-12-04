#!/bin/bash
# =============================================
# WhatsToot external health check
# يعمل كل دقيقتين عبر whatstoot-healthcheck.timer
# إذا لم يستجب الخادم 3 مرات متتالية (≈ 6 دقائق) يُعاد تشغيل الخدمة.
# هذا يغطي حالة تجمد عملية Node بالكامل التي لا يستطيع الحارس الداخلي اكتشافها.
# =============================================

SERVICE=whatstoot
URL="http://127.0.0.1:${WHATSTOOT_PORT:-3000}/api/health"
STATE_FILE=/run/whatstoot-healthcheck.fails
MAX_FAILS=3

# لا نفحص إذا كانت الخدمة متوقفة عمداً
if ! systemctl is-active --quiet "$SERVICE"; then
    echo 0 > "$STATE_FILE"
    exit 0
fi

# مهلة إقلاع: لا نحكم على الخدمة في أول 3 دقائق بعد التشغيل
started=$(systemctl show "$SERVICE" -p ActiveEnterTimestampMonotonic --value)
now=$(awk '{print int($1 * 1000000)}' /proc/uptime)
if [ -n "$started" ] && [ "$started" -gt 0 ] && [ $(( (now - started) / 1000000 )) -lt 180 ]; then
    exit 0
fi

if curl -fsS -m 20 -o /dev/null "$URL"; then
    echo 0 > "$STATE_FILE"
    exit 0
fi

fails=$(( $(cat "$STATE_FILE" 2>/dev/null || echo 0) + 1 ))
echo "$fails" > "$STATE_FILE"
logger -t whatstoot-healthcheck "health check failed ($fails/$MAX_FAILS)"

if [ "$fails" -ge "$MAX_FAILS" ]; then
    logger -t whatstoot-healthcheck "service unresponsive — restarting $SERVICE"
    echo 0 > "$STATE_FILE"
    systemctl restart "$SERVICE"
fi
