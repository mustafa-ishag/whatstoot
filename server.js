/**
 * WhatsToot Bot - نقطة الدخول الرئيسية
 * 
 * تطبيق Node.js واحد يجمع:
 * 1. WhatsApp Bot (whatsapp-web.js)
 * 2. Image Processing (كان PHP)
 * 3. Queue Worker (كان worker.php)
 * 4. REST API (كان PHP APIs)
 * 5. Dashboard (كان PHP index)
 */

// توقيت التطبيق: الرياض (يمكن تغييره عبر APP_TIMEZONE) — يجب ضبطه قبل أي استخدام للتاريخ
process.env.APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Riyadh';
process.env.TZ = process.env.APP_TIMEZONE;

const express = require('express');
const path = require('path');
const fs = require('fs');

// =============================================
// 1. تحميل الإعدادات
// =============================================
const config = require('./src/config');

console.log('');
console.log('╔══════════════════════════════════════════╗');
console.log('║   🤖 WhatsToot Bot v2.0 — Node.js       ║');
console.log('╚══════════════════════════════════════════╝');
console.log('');

// =============================================
// تنظيف الجلسة عند الطلب (flag file من disconnect API)
// =============================================
const clearFlagPath = path.join(config.BASE_PATH, '.clear_session');
const sessionAuthPath = path.join(config.BASE_PATH, '.wwebjs_auth');

if (fs.existsSync(clearFlagPath)) {
    console.log('🗑️ وُجدت علامة مسح الجلسة — جاري مسح الجلسة القديمة...');
    try {
        if (fs.existsSync(sessionAuthPath)) {
            fs.rmSync(sessionAuthPath, { recursive: true, force: true });
            console.log('🗑️ ✅ تم مسح ملفات الجلسة القديمة بنجاح');
        }
    } catch (err) {
        console.error('🗑️ ⚠️ فشل المسح العادي، جاري المحاولة بأمر rm -rf...');
        try {
            require('child_process').execSync(`rm -rf "${sessionAuthPath}"`);
            console.log('🗑️ ✅ تم مسح ملفات الجلسة (rm -rf)');
        } catch (e) {
            console.error('🗑️ ❌ فشل مسح الجلسة نهائياً:', e.message);
        }
    }
    // حذف علامة المسح
    try { fs.unlinkSync(clearFlagPath); } catch(e) {}
}

// =============================================
// 2. إنشاء المجلدات المطلوبة
// =============================================
const dirs = [
    config.TEMP_PATH,
    config.LOGS_PATH,
    path.dirname(config.DB_PATH),
    path.join(config.BASE_PATH, 'storage', 'backups')
];
for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
        console.log(`📁 Created directory: ${dir}`);
    }
}

// =============================================
// 3. تهيئة قاعدة البيانات
// =============================================
const db = require('./src/database');
db.getInstance(); // Initialize connection

const schemaPath = path.join(config.BASE_PATH, 'database', 'schema.sql');
if (fs.existsSync(schemaPath)) {
    db.applySchema(schemaPath);
    console.log('✅ Database schema applied');
}

// =============================================
// 4. تهيئة الخدمات
// =============================================
const Logger = require('./src/logger');
const logger = new Logger(config.LOGS_PATH, db.getInstance());

const UploaderFactory = require('./src/uploader-factory');
const uploader = UploaderFactory.create(logger);

const ImageProcessor = require('./src/image-processor');
const imageProcessor = new ImageProcessor(uploader, logger);

console.log(`📦 Storage Engine: ${config.STORAGE_ENGINE}`);
console.log(`📋 Work Order Digits: ${config.WORK_ORDER_DIGITS}`);

// =============================================
// 5. تهيئة Express
// =============================================
const app = express();

// ضغط gzip لردود JSON وملفات الواجهة (الصور والفيديو مستثناة تلقائياً لأنها مضغوطة أصلاً)
try {
    const compression = require('compression');
    app.use(compression({
        threshold: 1024,
        // بث الأحداث الحي (SSE) يجب ألا يُضغط حتى لا تتأخر الرسائل
        filter: (req, res) => req.path !== '/api/events' && compression.filter(req, res),
    }));
} catch (e) {
    console.log('ℹ️ حزمة compression غير مثبتة — الردود بدون ضغط');
}

app.use(express.json({ limit: '50mb' }));

// CORS headers
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, X-API-Key');
    if (req.method === 'OPTIONS') return res.sendStatus(200);
    next();
});

// خدمة الملفات الثابتة (Dashboard)
// الواجهة الجديدة (React) تُبنى في client/dist — وإن لم تكن مبنية نعود للواجهة القديمة
const reactDist = path.join(config.BASE_PATH, 'client', 'dist');
const hasReactBuild = fs.existsSync(path.join(reactDist, 'index.html'));
if (hasReactBuild) {
    // روابط الواجهة القديمة => الواجهة الجديدة
    app.get('/work-orders.html', (req, res) => res.redirect(301, '/work-orders'));
    app.get('/index.html', (req, res) => res.redirect(301, '/'));
    app.use(express.static(reactDist, {
        index: 'index.html',
        setHeaders: (res, filePath) => {
            // ملفات assets تحمل بصمة في اسمها => تخزين طويل، index.html => بدون تخزين
            if (filePath.includes(`${path.sep}assets${path.sep}`)) {
                res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            } else {
                res.setHeader('Cache-Control', 'no-cache');
            }
        },
    }));
    console.log('🖥️ Dashboard: React build (client/dist)');
} else {
    console.log('🖥️ Dashboard: legacy (public/) — شغّل npm run build:client لبناء الواجهة الجديدة');
}
app.use(express.static(path.join(config.BASE_PATH, 'public')));

// =============================================
// =============================================
// 6. تهيئة WhatsApp Bot
// =============================================
const WhatsAppBot = require('./src/whatsapp-bot');
const bot = new WhatsAppBot(imageProcessor, logger);

// =============================================
// كاش الوسائط المحلي: استعراض صور السينولجي بسرعة (يُفعَّل قبل أي رفع حتى تُخزَّن الملفات الجديدة)
// =============================================
const mediaCache = require('./src/media-cache');
mediaCache.init({
    baseDir: path.join(config.BASE_PATH, 'cache', 'media'),
    uploader,
    logger,
    maxBytes: (parseFloat(process.env.MEDIA_CACHE_MAX_GB) || 12) * 1024 ** 3,
    minFreeBytes: (parseFloat(process.env.MEDIA_CACHE_MIN_FREE_GB) || 8) * 1024 ** 3,
    isBusy: () => !!(bot.isProcessing || (bot.uploadQueue && bot.uploadQueue.length)),
    legacyDirs: [path.join(config.BASE_PATH, 'cache', 'thumbnails')],
});

// =============================================
// 7. تهيئة قارئ البريد الإلكتروني
// =============================================
const EmailReader = require('./src/email-reader');
const emailReader = new EmailReader(bot, logger, uploader);

// =============================================
// 8. تهيئة خدمات الصيانة والتنبيهات
// =============================================
const AlertService = require('./src/alert-service');
const alertService = new AlertService(logger);
bot.setAlertService(alertService);

const TempCleaner = require('./src/temp-cleaner');
const tempCleaner = new TempCleaner(logger);
tempCleaner.start();

const BackupService = require('./src/backup-service');
const backupService = new BackupService(logger);
backupService.start();

// جدولة تنظيف السجلات القديمة يومياً
setInterval(() => {
    const cleaned = db.cleanOldLogs(30);
    if (cleaned > 0) {
        logger.info(`Cleaned ${cleaned} old logs from activity_log`);
    }
}, 24 * 60 * 60 * 1000);

// =============================================
// 9. تسجيل API Routes
// =============================================
const Watchdog = require('./src/watchdog');
const watchdog = new Watchdog(bot, logger, {
    memorySoftLimitMb: parseInt(process.env.WATCHDOG_MEMORY_MB, 10) || 2200,
});
app.locals.watchdog = watchdog;

const apiRoutes = require('./src/api-routes');
apiRoutes.register(app, bot, uploader, logger, emailReader, alertService, backupService, tempCleaner);

// Dashboard routes (SPA fallback)
const dashboardIndex = hasReactBuild
    ? path.join(reactDist, 'index.html')
    : path.join(config.BASE_PATH, 'public', 'index.html');
app.get(['/', '/work-orders', '/work-orders/{*rest}'], (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(dashboardIndex);
});

// =============================================
// 10. تشغيل Queue Worker
// =============================================
const QueueWorker = require('./src/queue-worker');
const worker = new QueueWorker(uploader, logger, (chatId, message) => {
    return bot.sendMessage(chatId, message);
});


// =============================================
// 9. بدء التشغيل
// =============================================
const server = app.listen(config.PORT, config.HOST, () => {
    console.log('');
    console.log('╔══════════════════════════════════════════╗');
    console.log('║   ✅ WhatsToot Bot — Ready!              ║');
    console.log('╠══════════════════════════════════════════╣');
    console.log(`║   🌐 Dashboard: http://localhost:${config.PORT}     ║`);
    console.log(`║   📡 API:       http://localhost:${config.PORT}/api ║`);
    console.log('╚══════════════════════════════════════════╝');
    console.log('');
    console.log('📋 API Endpoints:');
    console.log(`   GET  /api/stats          — إحصائيات`);
    console.log(`   GET  /api/uploads        — قائمة الرفعات`);
    console.log(`   GET  /api/settings       — الإعدادات`);
    console.log(`   POST /api/settings       — تحديث إعداد`);
    console.log(`   POST /api/reset-wo       — إعادة تعيين أمر عمل`);
    console.log(`   POST /api/move-images    — نقل صور`);
    console.log(`   GET  /api/bot-status     — حالة البوت`);
    console.log(`   GET  /api/groups         — المجموعات`);
    console.log(`   POST /api/send-message   — إرسال رسالة`);
    console.log(`   GET  /api/logs           — سجل الأحداث`);
    console.log(`   GET  /api/test-storage   — اختبار التخزين`);
    console.log(`   GET  /api/email-status   — حالة قارئ البريد`);
    console.log(`   POST /api/check-email    — فحص البريد يدوياً`);
    console.log('');

    // بدء WhatsApp Bot + الحارس
    console.log('⏳ جاري تهيئة واتساب...\n');
    bot.initialize();
    watchdog.start();

    // بدء Queue Worker (بعد 3 ثوان)
    setTimeout(() => {
        worker.start(5000);
    }, 3000);

    // تسخين كاش الصور بالخلفية (الأحدث أولاً) + تنظيف دوري.
    // MEDIA_WARM_DAYS=0 (الافتراضي) = مصغّرات كل الأرشيف؛ الأصول تُحفظ فقط لآخر MEDIA_KEEP_ORIGINAL_DAYS يوماً
    const warmDays = parseInt(process.env.MEDIA_WARM_DAYS ?? '0', 10) || 0;
    const keepOriginalDays = parseInt(process.env.MEDIA_KEEP_ORIGINAL_DAYS, 10) || 14;
    mediaCache.startBackground(() => db.getRecentMediaForCache(warmDays), { keepOriginalDays });

    // بدء قارئ البريد (بعد 10 ثوان — ليعطي واتساب وقتاً للاتصال)
    if (config.EMAIL_ENABLED) {
        setTimeout(() => {
            console.log('📧 جاري تفعيل قارئ البريد الإلكتروني...');
            emailReader.start();
        }, 10000);
    } else {
        console.log('📧 قارئ البريد معطّل (EMAIL_ENABLED=false)');
    }
});

// لا تقتل أي عملية أخرى: إذا كان البورت محجوزاً نخرج ويعيد systemd المحاولة بعد 10 ثوانٍ
server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.error(`❌ البورت ${config.PORT} محجوز من عملية أخرى. تحقق بالأمر: sudo ss -ltnp | grep :${config.PORT}`);
    } else {
        console.error('❌ خطأ في السيرفر:', err.message);
    }
    process.exit(1);
});

// مهلات HTTP حتى لا تبقى اتصالات معلقة إلى الأبد
server.requestTimeout = 10 * 60 * 1000; // تنزيل ZIP كبير قد يأخذ وقتاً
server.headersTimeout = 65 * 1000;
server.keepAliveTimeout = 61 * 1000;

// =============================================
// معالجة إيقاف التطبيق بشكل آمن
// =============================================
let shuttingDown = false;
async function gracefulShutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n⏹️ إيقاف البوت وإغلاق المتصفح...');
    // إذا علق الإغلاق نخرج بالقوة بعد 20 ثانية
    setTimeout(() => process.exit(0), 20000).unref();
    try { watchdog.stop(); } catch(e) {}
    try { mediaCache.stop(); } catch(e) {}
    try { server.close(); } catch(e) {}
    try { worker.stop(); } catch(e) {}
    try { emailReader.stop(); } catch(e) {}
    try { tempCleaner.stop(); } catch(e) {}
    try { backupService.stop(); } catch(e) {}
    if (bot) {
        try {
            if (typeof bot.destroy === 'function') {
                await bot.destroy();
            } else if (bot.client) {
                await bot.client.destroy();
            }
            console.log('🛑 تم إغلاق عميل واتساب بنجاح');
        } catch (e) {}
    }
    logger.info('Bot shutting down');
    process.exit(0);
}


process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);

// نتجاوز الاستثناءات العابرة، لكن إذا تكررت بكثافة فالعملية في حالة سيئة => إعادة تشغيل نظيفة
let recentExceptions = [];
process.on('uncaughtException', (err) => {
    console.error('❌ Uncaught Exception:', err.stack || err.message);
    logger.error('Uncaught Exception: ' + err.message);
    const now = Date.now();
    recentExceptions = recentExceptions.filter(t => now - t < 10 * 60 * 1000);
    recentExceptions.push(now);
    if (recentExceptions.length > 20) {
        console.error('💀 استثناءات كثيرة خلال 10 دقائق — إعادة تشغيل العملية');
        gracefulShutdown().finally(() => process.exit(1));
    }
});

process.on('unhandledRejection', (reason) => {
    console.error('❌ Unhandled Rejection:', reason);
    logger.error('Unhandled Rejection: ' + String(reason));
});
