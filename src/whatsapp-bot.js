/**
 * WhatsAppBot - بوت واتساب
 * 
 * استخراج وتحسين كود البوت من node-bot/server.js
 * يستدعي ImageProcessor مباشرة بدلاً من إرسال HTTP إلى PHP
 */

const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const path = require('path');
const fs = require('fs');
const EventEmitter = require('events');
const config = require('./config');
const { downloadMediaDirect } = require('./media-downloader');
const WorkOrderExtractor = require('./work-order-extractor');
const { withTimeout } = require('./utils/with-timeout');

class WhatsAppBot extends EventEmitter {
    constructor(imageProcessor, logger) {
        super();
        this.imageProcessor = imageProcessor;
        this.logger = logger;

        // تعبير نمطي مرن لاستخراج رقم أمر العمل (يدعم 9 أرقام العادية و10 أرقام التي تبدأ بـ 4 للطوارئ)
        this.woPattern = new RegExp(`(?<!\\d)(?:(4\\d{9})|(\\d{${config.WORK_ORDER_DIGITS}}))(?!\\d)`);

        // إحصائيات مباشرة
        this.stats = {
            messagesReceived: 0,
            imagesProcessed: 0,
            videosProcessed: 0,
            textProcessed: 0,
            errors: 0,
            startTime: Date.now(),
        };

        // نظام تجميع الردود
        this.uploadBatches = new Map();
        this.BATCH_DELAY_MS = 30000;
        // دقة نسب الصور: فاصل يعتبر بعده الإرسال دفعة جديدة، ومدة انتظار رقم أمر عمل جديد
        this.HOLD_GAP_MS = parseInt(process.env.WO_HOLD_GAP_MS || '30000', 10);
        this.HOLD_WAIT_MS = parseInt(process.env.WO_HOLD_WAIT_MS || '60000', 10);

        // ذاكرة مؤقتة لحفظ آخر أمر عمل لكل مرسل
        this.recentWorkOrders = new Map();

        // نظام الطابور التتابعي
        this.uploadQueue = [];
        this.isProcessing = false;
        this.MAX_RETRIES = 3;
        this.RETRY_DELAY_MS = 5000;
        this.DELAY_BETWEEN_UPLOADS_MS = 1000;

        // المجموعات المراقبة
        this.monitoredGroups = config.MONITORED_GROUPS;

        // إزالة أقفال Chromium القديمة لتجنب تعليق المتصفح على السيرفر
        this._removeChromiumLocks();

        // عميل واتساب
        this.client = this._buildClient();

        this.isClientReady = false;
        this.qrCodeData = null;
        this.isReconnecting = false;
        this.isSyncingMessages = false;
        this.isDestroyed = false;
        this._reconnectTimeout = null;
        this._initRetryTimeout = null;
        this._unreadSyncTimeout = null;
        this._initAttempts = 0;

        // حالة الاتصال — يقرأها الـ Watchdog ولوحة التحكم
        // starting | qr | ready | disconnected | recovering | stopped
        this.connectionState = 'starting';
        this.stateSince = Date.now();
        this.lastReadyAt = null;
        this.lastMessageAt = null;
        this.lastDisconnectReason = null;

        this._setupEvents();
    }

    /**
     * إنشاء عميل واتساب جديد بنفس الإعدادات دائماً
     */
    _buildClient() {
        return new Client({
            authTimeoutMs: 120000,
            authStrategy: new LocalAuth({
                dataPath: path.join(config.BASE_PATH, '.wwebjs_auth'),
            }),
            webVersionCache: {
                type: 'none',
            },
            puppeteer: {
                headless: true,
                protocolTimeout: 180000, // لا تنتظر أي أمر للمتصفح أكثر من 3 دقائق
                args: [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--disable-accelerated-2d-canvas',
                    '--no-first-run',
                    '--no-zygote',
                    '--disable-gpu',
                    '--disable-crash-reporter',
                    '--disable-extensions',
                    '--disable-background-networking',
                    '--js-flags=--max-old-space-size=1024',
                ],
            },
        });
    }

    _setState(state) {
        if (this.connectionState === state) return;
        this.connectionState = state;
        this.stateSince = Date.now();
        if (state === 'ready') this.lastReadyAt = Date.now();
    }

    /**
     * ربط حدث انهيار المتصفح (Chrome crash) لتفعيل الاسترجاع فوراً
     */
    _watchBrowser() {
        const browser = this.client?.pupBrowser;
        if (!browser || browser.__whatstootWatched) return;
        browser.__whatstootWatched = true;
        browser.on('disconnected', () => {
            if (this.isDestroyed || this.manualDisconnect || this.isReconnecting) return;
            console.error('💥 متصفح واتساب أُغلق بشكل غير متوقع — جاري الاسترجاع...');
            this.isClientReady = false;
            this._setState('disconnected');
            this.lastDisconnectReason = 'browser_crashed';
            this.recover('browser_crashed').catch(() => { });
        });
    }

    /**
     * استرجاع كامل للعميل: إغلاق المتصفح القديم وتشغيل عميل جديد
     * يُستخدم من الـ Watchdog ومن أحداث الانقطاع
     */
    async recover(reason = 'unknown') {
        if (this.isDestroyed || this.manualDisconnect) return false;
        if (this.isReconnecting) return false;
        console.log(`🩺 استرجاع عميل واتساب (السبب: ${reason})...`);
        this.logger?.warning?.(`WhatsApp recovery triggered: ${reason}`);
        this._setState('recovering');
        try {
            await withTimeout(this.recreateClient(), 60000, 'recreateClient');
        } catch (e) {
            console.error('❌ فشل إغلاق العميل القديم أثناء الاسترجاع:', e.message);
            this.isReconnecting = false;
            this.client = this._buildClient();
            this._setupEvents();
        }
        this.initialize();
        return true;
    }

    /**
     * تهيئة أحداث عميل واتساب
     */
    _setupEvents() {
        // ملاحظة: لا نغيّر isClientReady هنا. واتساب ويب قد يعيد تحميل نفسه ويطلق أحداث
        // loading_screen بعد حدث ready، فكان البوت يبقى "غير جاهز" للأبد رغم أنه متصل
        // (فلا تُرسل رسائل التأكيد ويتأجل البريد). حالة الجاهزية تُحدد عبر ready/disconnected والحارس.
        this.client.on('loading_screen', (percent) => {
            console.log(`\n⏳ جاري تحميل واتساب ويب... ${percent}%`);
        });

        this.client.on('qr', async (qr) => {
            this.qrCodeData = qr;
            this._setState('qr');
            this._watchBrowser();
            this.emit('qr', { qr });
            console.log('\n==================================================');
            console.log('📌 امسح هذا الباركود (QR Code) بجوالك:');
            console.log('==================================================\n');
            qrcode.generate(qr, { small: true });

            if (this.alertService) {
                try {
                    const qrcodeLib = require('qrcode');
                    const qrDataUrl = await qrcodeLib.toDataURL(qr);
                    this.alertService.sendQrAlert(qrDataUrl).catch(() => { });
                } catch (e) {
                    this.alertService.sendQrAlert().catch(() => { });
                }
            }
        });

        this.client.on('ready', async () => {
            this.isClientReady = true;
            this.qrCodeData = null;
            this._initAttempts = 0;
            this._setState('ready');
            this._watchBrowser();
            this.emit('status', { ready: true, has_qr: false });
            console.log('\n✅ واتساب جاهز! البوت يراقب المجموعات الآن...');
            console.log(`🌐 API: http://localhost:${config.PORT}\n`);

            // تطبيق إصلاحات Puppeteer للتعامل مع أخطاء واتساب ويب الداخلية
            await this._applyPuppeteerFixes();

            // معالجة الرسائل المعلقة التي وصلت أثناء إيقاف البوت
            if (this._unreadSyncTimeout) clearTimeout(this._unreadSyncTimeout);
            this._unreadSyncTimeout = setTimeout(() => {
                this._unreadSyncTimeout = null;
                this.processUnreadMessages();
            }, 5000);
        });

        let authLogged = false;
        this.client.on('authenticated', () => {
            if (!authLogged) {
                console.log('✅ تمت المصادقة بنجاح!');
                authLogged = true;
                setTimeout(() => authLogged = false, 5000);
            }
        });

        this.client.on('auth_failure', (msg) => {
            console.error('❌ فشل المصادقة:', msg);
        });

        this.client.on('disconnected', (reason) => {
            this.isClientReady = false;
            this.lastDisconnectReason = String(reason || 'unknown');
            this._setState('disconnected');
            this.emit('status', { ready: false, reason });
            console.log('⚠️ تم قطع الاتصال:', reason);

            if (this.alertService && !this.manualDisconnect) {
                this.alertService.sendDisconnectAlert(reason).catch(() => { });
            }

            if (this.manualDisconnect) {
                console.log('🛑 قطع اتصال يدوي — لن يتم محاولة إعادة الاتصال هنا.');
                return;
            }

            if (this.isReconnecting) {
                console.log('⏳ عملية إعادة الاتصال جارية بالفعل، لن يتم جدولة محاولة مكررة.');
                return;
            }

            if (this._reconnectTimeout) clearTimeout(this._reconnectTimeout);
            console.log('🔄 جاري جدولة إعادة إنشاء عميل واتساب خلال 5 ثوانٍ...');
            this._reconnectTimeout = setTimeout(() => {
                this._reconnectTimeout = null;
                this.recover(`disconnected: ${reason}`).catch(e => {
                    console.error('❌ فشل إعادة الاتصال:', e.message);
                });
            }, 5000);
        });

        this.client.on('message_create', (msg) => {
            this.lastMessageAt = Date.now();
            // منع معالجة نفس الرسالة مرتين: واتساب ويب قد يطلق نفس الحدث أكثر من مرة
            // (إعادة الحقن بعد إعادة الاتصال أو رسائل ciphertext التي تُفك لاحقاً)
            const msgId = msg?.id?._serialized;
            if (msgId && this._isDuplicateMessage(msgId)) {
                console.log(`⏭️ تجاهل رسالة مكررة: ${msgId}`);
                return;
            }
            this._handleMessage(msg);
        });
    }

    _senderActivity() {
        if (!this._lastActivity) this._lastActivity = new Map();
        return this._lastActivity;
    }

    /**
     * تحديد رقم أمر العمل لملف وارد بدقة:
     * - رقم في الكابشن => يُستخدم فوراً (ويحسم أي دفعة محتجزة لنفس المرسل).
     * - ملف ضمن نفس الدفعة (فارق أقل من HOLD_GAP_MS عن آخر رسالة للمرسل) => آخر رقم.
     * - دفعة جديدة بعد فاصل زمني وبدون رقم => تُحتجز HOLD_WAIT_MS بانتظار رقم جديد،
     *   فإن لم يصل تُنسب لآخر رقم. هذا يمنع نسب صور أمر عمل جديد للرقم السابق.
     * @returns {{ wo: string|null, heldBatch: object|null }}
     */
    _decideWorkOrder(senderKey, caption, receivedAt, isHistoric, chatId, groupId = null, senderId = null) {
        const activity = this._senderActivity();
        const prevActivity = activity.get(senderKey) || 0;
        const match = caption ? caption.match(this.woPattern) : null;
        if (!isHistoric) activity.set(senderKey, receivedAt);

        if (match) {
            const wo = match[0];
            this.recentWorkOrders.set(senderKey, { workOrder: wo, timestamp: Date.now() });
            console.log(`🎯 تم استخراج رقم أمر العمل من الكابشن: ${wo}`);
            if (!isHistoric) this._resolveHeldBatch(senderKey, wo, 'كابشن');
            return { wo, heldBatch: null };
        }

        let cached = this.recentWorkOrders.get(senderKey);
        let cachedValid = cached && (Date.now() - cached.timestamp < 300000);
        // سياق قاعدة البيانات (آخر رقم رُفعت عليه ملفات هذا المرسل) حتى لا يتجاوز الاحتجاز
        if (!cachedValid && groupId && !isHistoric) {
            try {
                const dbWo = require('./database').getRecentContext(groupId, senderId);
                if (dbWo) {
                    cached = { workOrder: dbWo, timestamp: 0 };
                    cachedValid = true;
                }
            } catch (e) { }
        }

        if (isHistoric) {
            if (cachedValid) console.log(`🧠 تم استرجاع رقم أمر العمل من الذاكرة المؤقتة: ${cached.workOrder}`);
            return { wo: cachedValid ? cached.workOrder : null, heldBatch: null };
        }

        // دفعة محتجزة قائمة لنفس المرسل => ينضم إليها
        const held = this._heldBatches && this._heldBatches.get(senderKey);
        if (held && held.resolvedWo === undefined) {
            this._extendHeldBatch(held);
            return { wo: null, heldBatch: held };
        }

        if (!cachedValid) return { wo: null, heldBatch: null }; // لا يوجد رقم سابق: طابور الانتظار المعتاد

        const lastSignal = Math.max(prevActivity, cached.timestamp);
        if (receivedAt - lastSignal < this.HOLD_GAP_MS) {
            console.log(`🧠 نفس الدفعة — رقم أمر العمل: ${cached.workOrder}`);
            return { wo: cached.workOrder, heldBatch: null };
        }

        // دفعة جديدة بعد فاصل: نحتجزها بانتظار رقم أمر عمل جديد
        const batch = {
            senderKey,
            chatId,
            previousWo: cached.workOrder,
            startedAt: Date.now(),
            items: [],
            timer: null,
            resolvedWo: undefined,
        };
        if (!this._heldBatches) this._heldBatches = new Map();
        this._heldBatches.set(senderKey, batch);
        this._extendHeldBatch(batch);
        console.log(`⏸️ دفعة جديدة بعد ${Math.round((receivedAt - lastSignal) / 1000)} ثانية — انتظار ${this.HOLD_WAIT_MS / 1000} ثانية لرقم أمر عمل جديد قبل نسبها إلى ${cached.workOrder}`);
        return { wo: null, heldBatch: batch };
    }

    _extendHeldBatch(batch) {
        if (batch.timer) clearTimeout(batch.timer);
        // دقيقة بعد آخر ملف في الدفعة، وبحد أقصى 3 دقائق من بدايتها
        const remainingCap = batch.startedAt + 3 * 60 * 1000 - Date.now();
        const wait = Math.max(1000, Math.min(this.HOLD_WAIT_MS, remainingCap));
        batch.timer = setTimeout(() => {
            this._resolveHeldBatch(batch.senderKey, batch.previousWo, 'انتهاء المهلة', batch);
        }, wait);
    }

    _addToHeldBatch(batch, payload, chatId) {
        if (batch.resolvedWo !== undefined) {
            // الدفعة حُسمت أثناء تحميل هذا الملف
            payload.work_order = batch.resolvedWo || '';
            this._enqueueImage(payload, chatId, false);
            return;
        }
        batch.items.push({ payload, chatId });
        console.log(`⏸️ ملف محتجز (${batch.items.length}) بانتظار رقم أمر العمل...`);
    }

    /** حسم دفعة محتجزة برقم أمر عمل وإرسال ملفاتها للرفع */
    _resolveHeldBatch(senderKey, wo, reason, expected = null) {
        if (!this._heldBatches) return;
        const batch = this._heldBatches.get(senderKey);
        if (!batch || (expected && batch !== expected) || batch.resolvedWo !== undefined) return;
        if (batch.timer) clearTimeout(batch.timer);
        batch.resolvedWo = wo || '';
        this._heldBatches.delete(senderKey);
        console.log(`▶️ نسب ${batch.items.length} ملف محتجز لأمر العمل ${wo} (${reason})`);
        if (reason === 'انتهاء المهلة' && wo) {
            // تحديث وقت آخر رقم حتى تعامل الصور التالية المباشرة كنفس الدفعة
            this.recentWorkOrders.set(senderKey, { workOrder: wo, timestamp: Date.now() });
        }
        for (const { payload, chatId } of batch.items) {
            payload.work_order = wo || '';
            this._enqueueImage(payload, chatId, false);
        }
    }

    /**
     * واتساب يرسل صور/فيديو HD كرسالتين: نسخة عادية (الأب) ثم نسخة HD مرتبطة بها
     * (parentMsgKey + associationType = HD_*_DUAL_UPLOAD). تعيد معرف رسالة الأب الداخلي
     * إذا كانت هذه الرسالة نسخة HD، وإلا null.
     * @param {object} m - Message أو بيانات الرسالة الخام
     */
    static getHdParentId(m) {
        const d = m?._data || m || {};
        const pk = d.parentMsgKey;
        if (!pk) return null;
        const assoc = String(d.associationType ?? '');
        const kind = String(d.kind || '');
        const isDual = /DUAL_UPLOAD/i.test(assoc) || /^associated(Image|Video)$/i.test(kind) ||
            assoc === '5' || assoc === '10'; // قيم HD_VIDEO/HD_IMAGE الرقمية
        if (!isDual) return null;
        if (typeof pk === 'object') return pk.id || (pk._serialized ? String(pk._serialized).split('_')[2] : null) || null;
        // صيغة المفتاح النصي: fromMe_remote_id[_participant]
        const parts = String(pk).split('_');
        return parts.length >= 3 ? parts[2] : String(pk);
    }

    /** حالة نسخ HD: parentId -> { state: 'pending'|'done'|'failed', at } */
    _hdState() {
        if (!this._hdChildren) this._hdChildren = new Map();
        const now = Date.now();
        if (this._hdChildren.size > 500) {
            for (const [k, v] of this._hdChildren) if (now - v.at > 10 * 60 * 1000) this._hdChildren.delete(k);
        }
        return this._hdChildren;
    }

    /**
     * للنسخة العادية: ننتظر قليلاً لمعرفة هل ستصل نسخة HD. إذا وصلت ونجح تحميلها نتخطى العادية.
     * @returns {Promise<boolean>} true = تخطَّ هذه الرسالة لأن نسخة HD ستُرفع بدلاً منها
     */
    async _shouldSkipForHd(msg, receivedAt) {
        const id = msg?.id?.id;
        if (!id) return false;
        const map = this._hdState();
        // مهلة سماح حتى تصل نسخة HD (تصل عادة بعد 1-3 ثوانٍ)
        const graceUntil = receivedAt + 8000;
        while (Date.now() < graceUntil && !map.has(id)) await this._sleep(500);
        if (!map.has(id)) return false;
        // نسخة HD وصلت: ننتظر نتيجة تحميلها (حتى دقيقتين)
        const deadline = Date.now() + 120000;
        while (Date.now() < deadline && map.get(id)?.state === 'pending') await this._sleep(500);
        const state = map.get(id)?.state;
        if (state === 'failed') {
            console.log(`↩️ فشل تحميل نسخة HD — سيتم رفع النسخة العادية: ${id}`);
            return false;
        }
        console.log(`⏭️ تخطي النسخة العادية لأن نسخة HD وصلت: ${id}`);
        return true;
    }

    /**
     * يعيد true إذا سبق استلام هذه الرسالة (في الذاكرة خلال آخر 30 دقيقة، أو مسجلة كمعالجة في قاعدة البيانات)
     * ويسجلها فوراً حتى لا تمر نسخة ثانية تصل بعد أجزاء من الثانية.
     */
    _isDuplicateMessage(msgId) {
        if (!this._seenMessages) this._seenMessages = new Map();
        const now = Date.now();
        if (this._seenMessages.has(msgId)) return true;
        try {
            const db = require('./database');
            if (db.isMessageProcessed(msgId)) return true;
        } catch (e) { }
        this._seenMessages.set(msgId, now);
        if (this._seenMessages.size > 5000) {
            for (const [id, ts] of this._seenMessages) {
                if (now - ts > 30 * 60 * 1000) this._seenMessages.delete(id);
            }
        }
        return false;
    }

    setAlertService(alertService) {
        this.alertService = alertService;
    }


    /**
     * إزالة ملفات قفل Chromium القديمة لتفادي تعليق Puppeteer بعد إعادة التشغيل
     */
    _removeChromiumLocks() {
        try {
            const sessionDir = path.join(config.BASE_PATH, '.wwebjs_auth', 'session');
            if (fs.existsSync(sessionDir)) {
                const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];
                for (const lock of lockFiles) {
                    const lockPath = path.join(sessionDir, lock);
                    try {
                        if (fs.existsSync(lockPath) || fs.lstatSync(lockPath).isSymbolicLink()) {
                            fs.unlinkSync(lockPath);
                            console.log(`🔓 تم إزالة قفل الكروم القديم: ${lock}`);
                        }
                    } catch (e) { }
                }
            }
        } catch (err) {
            // صامت
        }
    }

    /**
     * تشغيل البوت
     */
    initialize() {
        if (!this.client || this.isDestroyed) return;
        this._removeChromiumLocks();
        this._setState('starting');
        const client = this.client;
        client.initialize().then(() => {
            if (client === this.client) this._watchBrowser();
        }).catch(err => {
            console.error('❌ خطأ أثناء تهيئة عميل واتساب:', err.message);
            if (this.manualDisconnect || this.isDestroyed) return;
            if (client !== this.client) return; // عميل قديم تم استبداله بالفعل
            if (this.isClientReady || this.qrCodeData) return; // العميل يعمل رغم الخطأ

            // إعادة المحاولة عند أي خطأ (وليس أخطاء المهلة فقط) مع تأخير متزايد
            this._initAttempts++;
            const delay = Math.min(10000 * this._initAttempts, 120000);
            if (this._initRetryTimeout) clearTimeout(this._initRetryTimeout);
            console.log(`🔄 إعادة محاولة تهيئة واتساب بعد ${delay / 1000} ثانية (محاولة ${this._initAttempts})...`);
            this._initRetryTimeout = setTimeout(() => {
                this._initRetryTimeout = null;
                this.recover(`init_failed: ${err.message}`).catch(() => { });
            }, delay);
        });
    }

    /**
     * إعادة إنشاء عميل واتساب من جديد (بعد قطع الاتصال)
     */
    async recreateClient() {
        if (this.isReconnecting) {
            console.log('⏳ عملية إعادة الاتصال جارية بالفعل — تم تجاهل الطلب المكرر.');
            return;
        }
        this.isReconnecting = true;
        this.isClientReady = false;

        // إلغاء أي مؤقتات نشطة
        if (this._reconnectTimeout) {
            clearTimeout(this._reconnectTimeout);
            this._reconnectTimeout = null;
        }
        if (this._initRetryTimeout) {
            clearTimeout(this._initRetryTimeout);
            this._initRetryTimeout = null;
        }
        if (this._unreadSyncTimeout) {
            clearTimeout(this._unreadSyncTimeout);
            this._unreadSyncTimeout = null;
        }

        // إغلاق العميل القديم والمتصفح بشكل نظيف
        if (this.client) {
            console.log('🛑 جاري إغلاق عميل واتساب القديم ومتصفحه...');
            await this._closeClient(this.client);
            this.client = null;
        }

        this._removeChromiumLocks();

        this.client = this._buildClient();

        this.qrCodeData = null;
        this._setupEvents();
        this.isReconnecting = false;
        console.log('🔄 تم إنشاء عميل واتساب جديد ونظيف');
    }

    /**
     * تطبيق إصلاحات برمجية مباشرة داخل صفحة واتساب ويب لتفادي أخطاء المكتبة (مثل خطأ memoize id property و getChat و No LID وسياق التنفيذ)
     */
    async _applyPuppeteerFixes(retries = 2) {
        if (!this.client?.pupPage) return;
        try {
            // 1. التحقق من وجود كائن WWebJS ودواله الأساسية، وإعادة حقنه فوراً إن لم يكن متوفراً
            let needsInjection = true;
            try {
                needsInjection = await this.client.pupPage.evaluate(() => {
                    return typeof window.WWebJS === 'undefined' || typeof window.WWebJS.getChat !== 'function';
                });
            } catch (evalErr) {
                if (evalErr.message && (evalErr.message.includes('Execution context was destroyed') || evalErr.message.includes('Cannot find context')) && retries > 0) {
                    await new Promise(r => setTimeout(r, 1500));
                    return this._applyPuppeteerFixes(retries - 1);
                }
                needsInjection = true;
            }

            if (needsInjection) {
                const { LoadUtils } = require('whatsapp-web.js/src/util/Injected/Utils');
                await this.client.pupPage.evaluate(LoadUtils);
            }

            await this.client.pupPage.evaluate(() => {
                if (!window.WWebJS) return;

                // 1. إصلاح getChat لدعم الوصول الآمن للمحادثات ومنع خطأ Cannot read properties of undefined
                if (window.WWebJS.getChat && !window.WWebJS._origGetChat) {
                    window.WWebJS._origGetChat = window.WWebJS.getChat;
                    window.WWebJS.getChat = async function (chatId, options = {}) {
                        try {
                            const res = await window.WWebJS._origGetChat(chatId, options);
                            if (res) return res;
                        } catch (e) {
                            // متابعة إلى المحاولة الاحتياطية
                        }

                        try {
                            const WidFactory = window.require?.('WAWebWidFactory');
                            let chatWid = WidFactory ? WidFactory.createWid(chatId) : chatId;
                            const ChatCol = (window.require && window.require('WAWebCollections')?.Chat) || window.Store?.Chat;
                            let chat = ChatCol ? ChatCol.get(chatWid) : null;
                            if (!chat) {
                                // استعلام وجود الرقم على الخادم لتحميل الـ LID وجهة الاتصال في الذاكرة
                                const QueryExists = window.require?.('WAWebQueryExistsJob');
                                if (QueryExists && QueryExists.queryExists) {
                                    try {
                                        const qRes = await QueryExists.queryExists(chatWid);
                                        if (qRes && qRes.wid) chatWid = qRes.wid;
                                    } catch (qe) { }
                                }
                                const FindChat = window.require?.('WAWebFindChatAction');
                                if (FindChat) {
                                    chat = (await FindChat.findOrCreateLatestChat(chatWid))?.chat;
                                }
                            }
                            if (chat && options.getAsModel && window.WWebJS.getChatModel) {
                                return await window.WWebJS.getChatModel(chat, { isChannel: /@\w*newsletter\b/.test(chatId) });
                            }
                            return chat;
                        } catch (err) {
                            return null;
                        }
                    };
                }

                // 2. إصلاح getMessageModel: منع الخطأ إذا فشل serialize بسبب memoize getter
                if (window.WWebJS.getMessageModel && !window.WWebJS._origGetMessageModel) {
                    window.WWebJS._origGetMessageModel = window.WWebJS.getMessageModel;
                    window.WWebJS.getMessageModel = function (message) {
                        try {
                            return window.WWebJS._origGetMessageModel(message);
                        } catch (err) {
                            const msgId = message?.id?._serialized || message?.id?.id || 'msg_' + Date.now();
                            return {
                                id: {
                                    _serialized: typeof msgId === 'string' ? msgId : 'msg_' + Date.now(),
                                    id: typeof msgId === 'string' ? msgId : 'msg_' + Date.now(),
                                    fromMe: true,
                                    remote: message?.to?._serialized || message?.to || ''
                                },
                                ack: 1,
                                _fallback: true, // نموذج بديل: لا يُعتبر دليلاً على الإرسال
                                type: message?.type || 'document',
                                body: message?.body || message?.caption || '',
                                t: Math.floor(Date.now() / 1000)
                            };
                        }
                    };
                }

                // 3. (أُزيل) تعديل يدوي سابق لدالة إرسال الوسائط (منذ 2026-09-20) كان يُرجع نجاحاً وهمياً
                // بينما لا تصل ملفات PDF أبداً. نعتمد الآن على دالة المكتبة الأصلية، ونستعيدها
                // إن كانت الصفحة الحالية ما زالت تحمل النسخة المعدّلة.
                if (window.WWebJS._origSendMessage) {
                    window.WWebJS.sendMessage = window.WWebJS._origSendMessage;
                    delete window.WWebJS._origSendMessage;
                }

                // 3ب. السبب الحقيقي لفشل إرسال المستندات: بيانات الوسائط (WAWebMediaData) تحتوي حقل id فارغاً،
                // ودالة الإرسال الأصلية تدمجها في الرسالة بعد مفتاحها فيُمسح المفتاح ويفشل الإرسال بخطأ
                // "Data passed to getter must include an id property". نعيد البيانات ككائن عادي بدون id
                // ونترك بناء الرسالة وإرسالها بالكامل لدالة المكتبة.
                if (window.WWebJS.processMediaData && !window.WWebJS._origProcessMediaData) {
                    window.WWebJS._origProcessMediaData = window.WWebJS.processMediaData;
                    window.WWebJS.processMediaData = async function (...args) {
                        const md = await window.WWebJS._origProcessMediaData(...args);
                        if (!md || typeof md.toJSON !== 'function') return md;
                        const data = md.toJSON();
                        delete data.id;
                        delete data.__x_id;
                        if (data.preview === undefined && md.preview !== undefined) data.preview = md.preview;
                        return data;
                    };
                }

                // 4. إصلاح resolveMediaBlob لتفادي خطأ (r: r) واستخراج الميديا بدقة حتى مع مستخدمي LID
                if (window.WWebJS && !window.WWebJS._origResolveMediaBlob) {
                    window.WWebJS._origResolveMediaBlob = window.WWebJS.resolveMediaBlob;
                    window.WWebJS.resolveMediaBlob = async function (msgId) {
                        try {
                            const { Msg } = window.require('WAWebCollections');
                            let msg = Msg.get(msgId);

                            // محاولة 1: البحث المباشر في نماذج الرسائل المحملة
                            if (!msg && typeof msgId === 'string') {
                                const parts = msgId.split('_');
                                const cleanId = parts.length > 2 ? parts[2] : msgId;
                                const models = Msg.getModelsArray ? Msg.getModelsArray() : (Msg.models || []);
                                msg = models.find(m => {
                                    if (!m || !m.id) return false;
                                    const serialized = m.id._serialized || m.id.toString?.();
                                    return serialized === msgId || (m.id.id && m.id.id === cleanId);
                                });
                            }

                            // محاولة 2: البحث داخل Chat.msgs
                            if (!msg && window.require) {
                                try {
                                    const ChatCol = window.require('WAWebCollections')?.Chat || window.Store?.Chat;
                                    if (ChatCol && typeof ChatCol.getModelsArray === 'function') {
                                        const chats = ChatCol.getModelsArray();
                                        for (const chat of chats) {
                                            if (chat && chat.msgs) {
                                                const msgs = chat.msgs.getModelsArray ? chat.msgs.getModelsArray() : [];
                                                const found = msgs.find(m => {
                                                    if (!m || !m.id) return false;
                                                    const serialized = m.id._serialized || m.id.toString?.();
                                                    return serialized === msgId || (m.id.id && msgId.includes(m.id.id));
                                                });
                                                if (found) {
                                                    msg = found;
                                                    break;
                                                }
                                            }
                                        }
                                    }
                                } catch (e) { }
                            }

                            // محاولة 3: استدعاء getMessagesById
                            if (!msg && Msg.getMessagesById) {
                                try {
                                    const res = await Msg.getMessagesById([msgId]);
                                    if (res && res.messages && res.messages.length) {
                                        msg = res.messages[0];
                                    }
                                } catch (e) { }
                            }

                            if (!msg) {
                                if (window.WWebJS._origResolveMediaBlob) {
                                    return await window.WWebJS._origResolveMediaBlob(msgId);
                                }
                                return null;
                            }

                            // بدء تنزيل الميديا إذا لم تكن جاهزة
                            if (typeof msg.downloadMedia === 'function') {
                                await msg.downloadMedia({
                                    downloadEvenIfExpensive: true,
                                    rmrReason: 1,
                                    isUserInitiated: true,
                                }).catch(() => { });
                            }

                            const InMemoryCache = window.require('WAWebMediaInMemoryBlobCache')?.InMemoryMediaBlobCache;
                            const cached = InMemoryCache ? InMemoryCache.get(msg.mediaObject?.filehash) : null;
                            let blob = cached || (msg.mediaObject?.mediaBlob?.forceToBlob ? msg.mediaObject.mediaBlob.forceToBlob() : null);

                            if (!blob && msg.mediaObject?.mediaBlob) {
                                blob = msg.mediaObject.mediaBlob;
                            }

                            if (!blob) return null;

                            return {
                                blob,
                                mimetype: msg.mimetype || msg.mediaData?.mimetype || 'image/jpeg',
                                filename: msg.filename || msg.mediaData?.filename || null,
                                filesize: msg.size || msg.mediaData?.size || (blob.size || 0)
                            };
                        } catch (e) {
                            if (window.WWebJS._origResolveMediaBlob) {
                                return await window.WWebJS._origResolveMediaBlob(msgId).catch(() => null);
                            }
                            return null;
                        }
                    };
                }

            });
            console.log('🛡️ تم تفعيل حماية Puppeteer ضد أخطاء WhatsApp Web memoize و resolveMediaBlob بنجاح');
        } catch (e) {
            if (e.message && (e.message.includes('Execution context was destroyed') || e.message.includes('Cannot find context')) && retries > 0) {
                await new Promise(r => setTimeout(r, 1500));
                return this._applyPuppeteerFixes(retries - 1);
            }
            console.error('⚠️ خطأ أثناء تطبيق حماية Puppeteer:', e.message);
        }
    }

    /**
     * إرسال رسالة نصية (يُستخدم من QueueWorker و EmailReader و API) مع إعادة المحاولة واستعادة سياق التنفيذ
     */
    async sendMessage(chatId, message, retries = 3) {
        if (!this.isClientReady) {
            // انتظار حتى 15 ثانية في حال كان العميل في طور إعادة الاتصال
            for (let i = 0; i < 15; i++) {
                await new Promise(r => setTimeout(r, 1000));
                if (this.isClientReady) break;
            }
            if (!this.isClientReady) {
                throw new Error('عميل واتساب غير متصل حالياً');
            }
        }

        let targetId = String(chatId).trim();
        if (!targetId.includes('@g.us') && !targetId.includes('@c.us') && !targetId.includes('@lid')) {
            let cleanNumber = targetId.replace(/[^0-9]/g, '');
            if (cleanNumber.startsWith('05') && cleanNumber.length === 10) {
                cleanNumber = '966' + cleanNumber.substring(1);
            } else if (cleanNumber.startsWith('5') && cleanNumber.length === 9) {
                cleanNumber = '966' + cleanNumber;
            }
            targetId = `${cleanNumber}@c.us`;
        }

        for (let attempt = 1; attempt <= retries; attempt++) {
            try {
                return await withTimeout(this.client.sendMessage(targetId, message), 60000, 'sendMessage');
            } catch (err) {
                const isRecoverable = err.message && (
                    err.message.includes('Execution context was destroyed') ||
                    err.message.includes('Cannot find context') ||
                    err.message.includes('id property') ||
                    err.message.includes('LID') ||
                    err.message.includes('getChat') ||
                    err.message.includes('Protocol error') ||
                    err.message.includes('WWebJS')
                );

                if (isRecoverable && attempt < retries) {
                    console.warn(`⚠️ محاولة إرسال رسالة ثانية (${attempt}/${retries}) بعد ثانيتين... السبب: ${err.message}`);
                    await this._applyPuppeteerFixes();
                    await new Promise(r => setTimeout(r, 2000));
                    continue;
                }
                throw err;
            }
        }
    }

    /**
     * إرسال ملف مستند (PDF أو غيره) بأمان تام عبر واتساب مع حماية كاملة وإعادة المحاولة التلقائية
     */
    async sendMediaDocument(chatId, filePath, filename, retries = 3) {
        if (!this.isClientReady) {
            // انتظار حتى 15 ثانية في حال كان العميل في طور إعادة الاتصال
            for (let i = 0; i < 15; i++) {
                await new Promise(r => setTimeout(r, 1000));
                if (this.isClientReady) break;
            }
            if (!this.isClientReady) {
                throw new Error('عميل واتساب غير متصل حالياً');
            }
        }

        const { MessageMedia } = require('whatsapp-web.js');
        const fs = require('fs');

        if (!fs.existsSync(filePath)) {
            throw new Error(`الملف غير موجود: ${filePath}`);
        }

        // تنسيق وجهة الإرسال بدقة
        let targetId = chatId.trim();
        if (!targetId.includes('@g.us') && !targetId.includes('@c.us') && !targetId.includes('@lid')) {
            let cleanNumber = targetId.replace(/[^0-9]/g, '');
            if (cleanNumber.startsWith('05') && cleanNumber.length === 10) {
                cleanNumber = '966' + cleanNumber.substring(1);
            } else if (cleanNumber.startsWith('5') && cleanNumber.length === 9) {
                cleanNumber = '966' + cleanNumber;
            }
            targetId = `${cleanNumber}@c.us`;
        }

        const stats = fs.statSync(filePath);
        const media = MessageMedia.fromFilePath(filePath);
        if (filename) {
            media.filename = filename;
        }
        if (!media.mimetype) {
            media.mimetype = 'application/pdf';
        }

        console.log(`📤 جاري إرسال مستند إلى ${targetId}: ${filename || path.basename(filePath)} (${(stats.size / 1024).toFixed(1)} KB)`);

        // التأكد من تطبيق حماية Puppeteer قبل الإرسال
        await this._applyPuppeteerFixes();

        const docName = filename || path.basename(filePath);
        // وقت بداية الإرسال (ثوانٍ) للبحث عن المستند في المحادثة عند التحقق
        const sinceTs = Math.floor(Date.now() / 1000) - 5;

        // إرسال الملف مع إعادة المحاولة، والتحقق الفعلي من وصوله لخادم واتساب
        for (let attempt = 1; attempt <= retries; attempt++) {
            try {
                // قبل إعادة المحاولة: ربما وصل المستند في المحاولة السابقة متأخراً — لا نكرره
                if (attempt > 1) {
                    const prior = await this._verifyDocumentDelivered(targetId, null, docName, sinceTs, 5000);
                    if (prior.ok) {
                        console.log(`✅ المستند وصل من المحاولة السابقة (ack=${prior.ack}): ${docName}`);
                        return prior;
                    }
                }

                const res = await withTimeout(this.client.sendMessage(targetId, media, {
                    sendMediaAsDocument: true,
                    filename: docName,
                    caption: docName,
                    waitUntilMsgSent: true,
                }), 180000, 'sendMediaDocument');

                const realId = res && !res._data?._fallback ? res.id?._serialized : null;
                const check = await this._verifyDocumentDelivered(targetId, realId, docName, sinceTs, 90000);
                if (!check.ok) {
                    throw new Error(`لم يصل المستند لخادم واتساب (${check.reason}${check.ack !== undefined ? `, ack=${check.ack}` : ''})`);
                }
                console.log(`✅ تم تسليم المستند إلى ${targetId} (ack=${check.ack}): ${docName}`);
                return res || check;
            } catch (err) {
                console.warn(`⚠️ محاولة إرسال مستند (${attempt}/${retries}) إلى ${targetId} فشلت: ${err.message}`);
                if (attempt < retries) {
                    await this._applyPuppeteerFixes();
                    await new Promise(r => setTimeout(r, 3000 * attempt));
                    continue;
                }
                throw err;
            }
        }
    }

    /**
     * التحقق من أن مستنداً أُرسل فعلاً: يبحث عن الرسالة (بالمعرف أو باسم الملف داخل المحادثة)
     * وينتظر حتى يؤكد خادم واتساب استلامها (ack >= 1).
     * @returns {Promise<{ok: boolean, ack?: number, id?: string, reason?: string}>}
     */
    async _verifyDocumentDelivered(targetId, msgId, filename, sinceTs, timeoutMs = 90000) {
        const page = this.client?.pupPage;
        if (!page || page.isClosed()) return { ok: false, reason: 'page_closed' };
        try {
            return await withTimeout(page.evaluate(async (targetId, msgId, filename, sinceTs, timeoutMs) => {
                const C = window.require('WAWebCollections');
                let chat = null;
                try { chat = await window.WWebJS.getChat(targetId, { getAsModel: false }); } catch (e) { }
                const find = () => {
                    let m = msgId ? C.Msg.get(msgId) : null;
                    if (!m) {
                        const pool = chat?.msgs?.getModelsArray ? chat.msgs.getModelsArray() : C.Msg.getModelsArray();
                        for (let i = pool.length - 1; i >= 0; i--) {
                            const x = pool[i];
                            if (x?.id?.fromMe && x.type === 'document' && x.t >= sinceTs &&
                                (x.filename === filename || x.caption === filename)) { m = x; break; }
                        }
                    }
                    return m;
                };
                const deadline = Date.now() + timeoutMs;
                let m = null;
                do {
                    m = find();
                    if (m && m.ack >= 1) return { ok: true, ack: m.ack, id: m.id._serialized };
                    if (m && m.ack < 0) return { ok: false, reason: 'ack_error', ack: m.ack, id: m.id._serialized };
                    await new Promise(r => setTimeout(r, 2000));
                } while (Date.now() < deadline);
                return m ? { ok: false, reason: 'not_acked', ack: m.ack, id: m.id._serialized } : { ok: false, reason: 'not_found' };
            }, targetId, msgId, filename, sinceTs, timeoutMs), timeoutMs + 30000, 'verify document');
        } catch (e) {
            return { ok: false, reason: `verify_error: ${e.message}` };
        }
    }

    /**
     * معالج الرسائل الرئيسي
     */
    async _handleMessage(msg, isHistoric = false) {
        try {
            this.stats.messagesReceived++;
            console.log(`📥 رسالة ${isHistoric ? 'سابقة' : 'جديدة'}: من=${msg.from}, من_تلقائي=${msg.fromMe}, النوع=${msg.type}, النص=${msg.body ? msg.body.substring(0, 30) : ''}, id=${msg.id?.id || '-'}`);

            // تجاهل الرسائل التلقائية المرسلة بواسطة البوت نفسه لتفادي الحلقات التكرارية
            if (msg.fromMe) {
                const body = msg.body || '';
                if (
                    body.startsWith('✅ تم رفع') ||
                    body.startsWith('📎 تم ربط') ||
                    body.startsWith('📨 ملخص') ||
                    body.startsWith('▬▬▬▬') ||
                    body.includes('تم حفظ رقم أمر العمل')
                ) {
                    return;
                }
            }

            // تجاهل رسائل الحالة والمحادثات الفردية مبكراً لتجنب أخطاء Puppeteer (مثل خطأ r: r)
            if (!msg.from || !msg.from.includes('@g.us')) return;

            // تجاهل الرسائل الإدارية وإشعارات النظام التي لا تحتوي وسائط أو نصوص
            const ignoredTypes = [
                'message_history_notice',
                'notification_template',
                'e2e_notification',
                'call_log',
                'gp2',
                'protocol',
                'revoked'
            ];
            if (ignoredTypes.includes(msg.type)) {
                if (msg.id?._serialized) {
                    try {
                        const db = require('./database');
                        db.markMessageProcessed(msg.id._serialized, msg.from);
                    } catch (e) { }
                }
                return;
            }

            let groupId = msg.from;
            let groupName = 'Unknown Group';

            // محاولة جلب اسم المجموعة مباشرة من الذاكرة لتجنب استدعاء GroupMetadata.update المعطل في واتساب ويب
            let resolvedName = null;
            if (this.client?.pupPage) {
                try {
                    resolvedName = await this.client.pupPage.evaluate((cId) => {
                        const ChatCol = window.require?.('WAWebCollections')?.Chat || window.Store?.Chat;
                        const c = ChatCol ? ChatCol.get(cId) : null;
                        return c ? (c.name || c.formattedTitle) : null;
                    }, groupId);
                } catch (e) { }
            }

            if (resolvedName) {
                groupName = resolvedName;
            } else {
                // جلب الاسم من جدول المجموعات أو سجلات الرفع السابقة
                try {
                    const db = require('./database');
                    const groupRow = db.getInstance().prepare('SELECT name FROM groups WHERE id = ?').get(groupId);
                    if (groupRow && groupRow.name) {
                        groupName = groupRow.name;
                    } else {
                        const row = db.getInstance().prepare('SELECT group_name FROM uploads WHERE group_id = ? AND group_name IS NOT NULL LIMIT 1').get(groupId);
                        if (row && row.group_name) {
                            groupName = row.group_name;
                        } else {
                            groupName = groupId.split('@')[0];
                        }
                    }
                } catch (dbErr) {
                    groupName = groupId.split('@')[0];
                }
            }

            // حفظ وتحديث المجموعة في قاعدة البيانات تلقائياً
            try {
                const db = require('./database');
                db.saveGroup(groupId, groupName);
            } catch (e) { }

            // فحص هل المجموعة مراقبة
            if (this.monitoredGroups && this.monitoredGroups !== 'all') {
                const groups = Array.isArray(this.monitoredGroups)
                    ? this.monitoredGroups
                    : this.monitoredGroups.split(',').map(name => name.trim());
                if (!groups.includes(groupId) && !groups.includes(groupName)) {
                    return;
                }
            }

            // استخراج اسم المرسل
            let senderName = msg._data?.notifyName || msg.author || msg.from;
            let senderId = msg.author || msg.from;

            // =============================================
            // 📎 معالجة الميديا (صور، فيديو، PDF)
            // =============================================
            if (msg.hasMedia) {
                const inFlightChat = msg.from;
                this._trackMediaInFlight(inFlightChat, 1);
                try {
                const receivedAt = Date.now();
                const hdParentId = WhatsAppBot.getHdParentId(msg);
                if (hdParentId) {
                    // هذه نسخة HD لصورة سابقة: نبلغ النسخة العادية حتى لا تُرفع مرتين
                    this._hdState().set(hdParentId, { state: 'pending', at: Date.now() });
                    console.log(`🔗 نسخة HD للرسالة ${hdParentId}`);
                }

                // تحديد رقم أمر العمل قبل التحميل (بترتيب وصول الرسائل الفعلي)
                if (!this._captionById) this._captionById = new Map();
                let caption = WorkOrderExtractor.normalizeDigits(msg.body || '');
                if (msg.id?.id && caption) {
                    this._captionById.set(msg.id.id, caption);
                    if (this._captionById.size > 500) this._captionById.delete(this._captionById.keys().next().value);
                }
                // نسخة HD بدون كابشن: نأخذ كابشن النسخة العادية
                if (hdParentId && !caption) {
                    for (let i = 0; i < 6 && !this._captionById.has(hdParentId); i++) await this._sleep(500);
                    caption = this._captionById.get(hdParentId) || '';
                }
                const senderKey = `${groupId}_${senderId}`;
                const { wo, heldBatch } = this._decideWorkOrder(senderKey, caption, receivedAt, isHistoric, msg.from, groupId, senderId);

                const media = await this._downloadMediaWithRetry(msg);
                if (!media) {
                    console.log('⚠️ فشل تحميل الميديا بعد عدة محاولات');
                    if (hdParentId) this._hdState().set(hdParentId, { state: 'failed', at: Date.now() });
                    this.stats.errors++;
                    return;
                }
                if (hdParentId) this._hdState().set(hdParentId, { state: 'done', at: Date.now() });

                const isImage = media.mimetype.startsWith('image/');
                const isVideo = media.mimetype.startsWith('video/');
                const isPdf = media.mimetype === 'application/pdf';

                if (!isImage && !isVideo && !isPdf) {
                    console.log(`⏩ تم تجاهل ميديا غير مدعومة: ${media.mimetype}`);
                    return;
                }

                const mediaIcon = isPdf ? '📄' : (isVideo ? '🎬' : '🖼');
                const mediaType = isPdf ? 'PDF' : (isVideo ? 'فيديو' : 'صورة');
                console.log(`\n${mediaIcon} ${mediaType} ورد من ${senderName} (${senderId}) في ${groupName}`);

                if (isImage) this.stats.imagesProcessed++;
                if (isVideo) this.stats.videosProcessed++;

                // نسخة عادية لها نسخة HD؟ نرفع HD فقط
                if (!hdParentId && (isImage || isVideo)) {
                    if (isHistoric) {
                        if (msg.id?.id && this._hdState().get(msg.id.id)?.state === 'done') return;
                    } else if (await this._shouldSkipForHd(msg, receivedAt)) {
                        return;
                    }
                }

                // حفظ الميديا مباشرة في القرص لتفريغ الذاكرة فوراً ومنع OOM
                const crypto = require('crypto');
                const ext = this.imageProcessor.uploader.getExtensionFromMime(media.mimetype || 'image/jpeg');
                const prefix = isPdf ? 'pdf' : (isVideo ? 'vid' : 'img');
                const tempExt = isPdf ? 'pdf' : ext;
                const tempName = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${tempExt}`;
                const tempPath = path.join(config.TEMP_PATH, tempName);

                const mediaBuffer = Buffer.from(media.data, 'base64');
                fs.writeFileSync(tempPath, mediaBuffer);
                const fileHash = this.imageProcessor.checker.hashData(mediaBuffer);

                const payload = {
                    type: isPdf ? 'pdf' : (isVideo ? 'video' : 'image'),
                    temp_path: tempPath,
                    file_hash: fileHash,
                    mimetype: media.mimetype,
                    original_filename: media.filename || null,
                    caption,
                    work_order: wo || '',
                    group_id: groupId,
                    group_name: groupName,
                    sender: senderId,
                    sender_name: senderName,
                    timestamp: msg.timestamp || Math.floor(Date.now() / 1000),
                    message_id: msg.id._serialized,
                };

                if (heldBatch) {
                    this._addToHeldBatch(heldBatch, payload, msg.from);
                } else {
                    this._enqueueImage(payload, msg.from, isHistoric);
                }
                return;
                } finally {
                    this._trackMediaInFlight(inFlightChat, -1);
                }
            }

            // =============================================
            // 💬 معالجة النصوص
            // =============================================
            const text = msg.body?.trim();
            if (!text) return;

            // أوامر البوت (لا تُنفذ على الرسائل القديمة أثناء إعادة التشغيل)
            if (!isHistoric) {
                if (await this._handleBotCommands(text, msg, groupId, senderName, senderId)) return;
            }

            // فحص إذا كان النص يحتوي رقم أمر عمل
            const normalizedText = WorkOrderExtractor.normalizeDigits(text);
            if (!this.woPattern.test(normalizedText)) return;

            const textMatch = normalizedText.match(this.woPattern);
            if (textMatch) {
                const wo = textMatch[0];
                const senderKey = `${groupId}_${senderId}`;
                this.recentWorkOrders.set(senderKey, { workOrder: wo, timestamp: Date.now() });
                console.log(`🎯 تم حفظ رقم أمر العمل من الرسالة النصية: ${wo}`);
                if (!isHistoric) {
                    this._senderActivity().set(senderKey, Date.now());
                    // صور محتجزة بانتظار رقم جديد؟ تُنسب لهذا الرقم
                    this._resolveHeldBatch(senderKey, wo, 'رقم جديد');
                }
            }

            this.stats.textProcessed++;
            console.log(`\n💬 نص يحتوي رقم أمر عمل من ${senderName} في ${groupName}: ${text}`);

            const result = this.imageProcessor.processText({
                body: text,
                group_id: groupId,
                group_name: groupName,
                sender: senderId,
                sender_name: senderName,
            });

            if (result?.success && result.work_order) {
                console.log(`✅ رقم أمر العمل: ${result.work_order}`);
                if (result.queued_images_updated > 0) {
                    console.log(`📎 تم ربط ${result.queued_images_updated} صورة معلّقة`);
                    // إرسال الرد للمجموعة فقط في حالة الرسائل الجديدة وليس التاريخية
                    if (!isHistoric) {
                        await msg.reply(`📎 تم ربط ${result.queued_images_updated} صورة بأمر العمل ${result.work_order}`);
                    }
                }
            }

        } catch (error) {
            console.error('❌ خطأ في معالجة الرسالة:', error instanceof Error ? (error.stack || error.message) : error);
            this.stats.errors++;
        } finally {
            if (msg?.id?._serialized) {
                try {
                    const db = require('./database');
                    db.markMessageProcessed(msg.id._serialized, msg.from);
                } catch (e) { }
            }
        }
    }

    /**
     * معالجة أوامر البوت
     * @returns {boolean} true إذا تمت معالجة أمر
     */
    async _handleBotCommands(text, msg, groupId, senderName, senderId) {
        const db = require('./database');

        // أمر إعادة تعيين: !reset 262040204
        const resetMatch = text.match(/^!reset\s+(\d+)$/i);
        if (resetMatch) {
            const wo = resetMatch[1];
            console.log(`\n🔄 أمر إعادة تعيين من ${senderName}: WO ${wo}`);
            try {
                const result = db.resetWorkOrder(wo);
                await msg.reply(`🔄 تم إعادة تعيين أمر العمل ${wo}\n🗑️ تم حذف ${result.deletedUploads} سجل\n✅ يمكنك الآن إعادة رفع الصور`);
            } catch (e) {
                await msg.reply(`❌ خطأ: ${e.message}`);
            }
            return true;
        }

        // أمر حالة الطابور: !status
        if (text === '!status') {
            const queueInfo = `📊 حالة البوت:\n📥 الطابور: ${this.uploadQueue.length} ملف\n⚙️ المعالجة: ${this.isProcessing ? 'نعم' : 'لا'}\n📸 صور: ${this.stats.imagesProcessed}\n🎬 فيديوهات: ${this.stats.videosProcessed}\n❌ أخطاء: ${this.stats.errors}`;
            await msg.reply(queueInfo);
            return true;
        }

        // أمر نقل صور: !move 262040204 123456789 3
        const moveMatch = text.match(/^!move\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/i);
        if (moveMatch) {
            const fromWO = moveMatch[1];
            const toWO = moveMatch[2];
            const count = parseInt(moveMatch[3] || '1', 10);
            console.log(`\n📦 أمر نقل من ${senderName}: ${count} صورة من WO ${fromWO} إلى WO ${toWO}`);
            try {
                const SynologyUploader = require('./synology-uploader');
                const images = db.getUploadsForMove(fromWO, count);
                if (images.length === 0) {
                    await msg.reply(`❌ لا توجد صور في أمر العمل ${fromWO}`);
                    return true;
                }
                const newFolder = await this.imageProcessor.uploader.getOrCreateFolder(toWO);
                const oldFolder = await this.imageProcessor.uploader.getOrCreateFolder(fromWO);

                let moved = 0;
                for (const img of images) {
                    db.updateUploadWorkOrder(img.id, toWO);
                    try {
                        if (this.imageProcessor.uploader.moveFile) {
                            await this.imageProcessor.uploader.moveFile(oldFolder + '/' + img.file_name, newFolder);
                        }
                    } catch (e) {
                        this.logger.warning(`Could not move file ${img.file_name} on NAS: ${e.message}`);
                    }
                    moved++;
                }
                await msg.reply(`📦 تم نقل ${moved} صورة\n📤 من: ${fromWO}\n📥 إلى: ${toWO}`);
            } catch (e) {
                await msg.reply(`❌ خطأ: ${e.message}`);
            }
            return true;
        }

        // أمر المساعدة: !help
        if (text === '!help') {
            const help = `🤖 أوامر البوت:\n\n` +
                `📋 *!status* — حالة البوت والطابور\n` +
                `🔄 *!reset 262040204* — مسح سجلات أمر عمل لإعادة الرفع\n` +
                `📦 *!move 111111111 222222222 3* — نقل آخر 3 صور من أمر عمل لآخر\n` +
                `❓ *!help* — عرض هذه الأوامر`;
            await msg.reply(help);
            return true;
        }

        return false;
    }

    // =============================================
    // 📦 نظام الطابور التتابعي
    // =============================================

    /** تتبّع الملفات التي ما زالت تُحمّل من واتساب لكل محادثة */
    _trackMediaInFlight(chatId, delta) {
        if (!this._mediaInFlight) this._mediaInFlight = new Map();
        const n = (this._mediaInFlight.get(chatId) || 0) + delta;
        if (n > 0) this._mediaInFlight.set(chatId, n);
        else this._mediaInFlight.delete(chatId);
    }

    /** هل ما زالت هناك ملفات لهذه المحادثة لم تُرفع بعد (تحميل، طابور، رفع جارٍ، دفعة محتجزة)؟ */
    _chatHasPendingMedia(chatId) {
        if (this._mediaInFlight && this._mediaInFlight.get(chatId) > 0) return true;
        if (this._currentQueueChat === chatId) return true;
        if (this.uploadQueue.some(item => item.chatId === chatId && !item.silent)) return true;
        if (this._heldBatches) {
            for (const held of this._heldBatches.values()) {
                if (held.items.some(it => it.chatId === chatId)) return true;
            }
        }
        return false;
    }

    _enqueueImage(payload, chatId, silent = false) {
        this.uploadQueue.push({ payload, chatId, retries: 0, silent });
        console.log(`📥 صورة أُضيفت للطابور (الحجم: ${this.uploadQueue.length}) ${silent ? '[صامت]' : ''}`);
        this._processQueue();
    }

    async _processQueue() {
        if (this.isProcessing) return;
        if (this.uploadQueue.length === 0) return;

        this.isProcessing = true;
        this.queueItemStartedAt = null;

        try {
        while (this.uploadQueue.length > 0) {
            const item = this.uploadQueue.shift();
            const { payload, chatId, retries, silent } = item;
            this.queueItemStartedAt = Date.now();
            this._currentQueueChat = silent ? null : chatId;

            try {
                // ✨ استدعاء مباشر بدلاً من HTTP — بحد أقصى 5 دقائق للملف حتى لا يتجمد الطابور
                const result = await withTimeout(this.imageProcessor.processImage(payload), 5 * 60 * 1000, 'processImage');

                if (result && result.success) {
                    console.log(`✅ ${result.action}: ${result.message || ''}`);
                    this._handleUploadResult(result, payload, chatId, silent);
                } else {
                    const errorMsg = result?.message || 'Unknown error';
                    console.error(`❌ Processing Error: ${errorMsg}`);

                    if (retries < this.MAX_RETRIES && this._isRetryableError(errorMsg)) {
                        console.log(`🔄 إعادة المحاولة ${retries + 1}/${this.MAX_RETRIES}...`);
                        await this._sleep(this.RETRY_DELAY_MS);
                        this.uploadQueue.unshift({ payload, chatId, retries: retries + 1, silent });
                    } else {
                        this.stats.errors++;
                        console.error(`💀 فشل نهائي بعد ${retries} محاولة`);
                    }
                }
            } catch (error) {
                console.error('❌ خطأ غير متوقع:', error.message);
                this.stats.errors++;
                // لا نعيد إدخال الملف بعد انتهاء المهلة: العملية الأصلية قد تكتمل لاحقاً
                // وإعادة المحاولة كانت تسبب رفع نفس الملف مرتين
                if (error.isTimeout) {
                    console.warn(`⏱️ انتهت مهلة معالجة ${payload.message_id || payload.temp_path} — لن تُعاد لتجنب التكرار`);
                }
            }

            if (this.uploadQueue.length > 0) {
                await this._sleep(this.DELAY_BETWEEN_UPLOADS_MS);
            }
        }
        } finally {
            this.isProcessing = false;
            this.queueItemStartedAt = null;
            this._currentQueueChat = null;
        }
    }

    _handleUploadResult(result, payload, chatId, silent = false) {
        if (result.action === 'uploaded' && result.work_order) {
            if (silent) {
                console.log(`🤫 معالجة صامتة لملف سابق (بدون إرسال رسالة للمجموعة): ${result.file_name} لأمر العمل ${result.work_order}`);
            } else {
                const batchKey = `${payload.group_id}_${result.work_order}`;

                if (!this.uploadBatches.has(batchKey)) {
                    this.uploadBatches.set(batchKey, {
                        workOrder: result.work_order,
                        count: 0,
                        files: [],
                        chatId,
                        timer: null,
                    });
                }

                const batch = this.uploadBatches.get(batchKey);
                if (!batch.firstAt) batch.firstAt = Date.now();
                batch.count++;
                batch.files.push(result.file_name);

                if (batch.timer) clearTimeout(batch.timer);
                const fire = async () => {
                    // ملفات نفس المحادثة ما زالت تُحمّل/تنتظر في الطابور/محتجزة؟ ننتظر حتى تكتمل
                    // فيصل تأكيد واحد للدفعة كلها (الرفع عبر QuickConnect يأخذ 10-30 ث لكل ملف)،
                    // بحد أقصى 5 دقائق من أول ملف حتى لا يتأخر التأكيد كثيراً
                    if (this._chatHasPendingMedia(batch.chatId) && Date.now() - batch.firstAt < 5 * 60 * 1000) {
                        batch.timer = setTimeout(fire, 10000);
                        return;
                    }
                    // نحذف الدفعة أولاً حتى تبدأ أي ملفات جديدة دفعة مستقلة أثناء إعادة محاولات الإرسال
                    this.uploadBatches.delete(batchKey);
                    const mediaWord = batch.count === 1 ? 'ملف' : 'ملفات';
                    const summary = batch.count === 1
                        ? `✅ تم رفع ملف واحد بنجاح\n📁 أمر العمل: ${batch.workOrder}`
                        : `✅ تم رفع ${batch.count} ${mediaWord} بنجاح\n📁 أمر العمل: ${batch.workOrder}`;

                    // إعادة المحاولة حتى ~10 دقائق إذا كان واتساب يعيد الاتصال، حتى يصل التأكيد دائماً
                    const MAX_ATTEMPTS = 6;
                    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
                        try {
                            await this.sendMessage(batch.chatId, summary);
                            console.log(`📨 ملخص مُرسل: ${batch.count} صورة لأمر العمل ${batch.workOrder}`);
                            return;
                        } catch (e) {
                            console.error(`❌ خطأ إرسال ملخص (محاولة ${attempt}/${MAX_ATTEMPTS}):`, e.message);
                            if (attempt < MAX_ATTEMPTS) await this._sleep(attempt * 30 * 1000);
                        }
                    }
                };
                batch.timer = setTimeout(fire, this.BATCH_DELAY_MS);
            }

        } else if (result.action === 'queued') {
            console.log('⏳ الصورة في الطابور...');
        } else if (result.action === 'skipped') {
            console.log('⚠️ صورة مكررة — تم التخطي');
        }

        // إطلاق حدث لحظي لتغذية لوحة التحكم الحية
        try {
            this.emit('upload', {
                action: result.action,
                work_order: result.work_order || payload.work_order,
                file_name: result.file_name,
                group_id: payload.group_id,
                group_name: payload.group_name,
                sender: payload.sender,
                sender_name: payload.sender_name,
                status: result.action === 'uploaded' ? 'completed' : (result.action === 'skipped' ? 'duplicate' : 'waiting'),
                timestamp: new Date().toISOString(),
            });
        } catch (e) { }
    }

    /**
     * تحميل الميديا مع إعادة محاولة وتأخير وطريقة بديلة
     */
    async _downloadMediaWithRetry(msg, maxRetries = 2, delayMs = 1000) {
        if (!msg || !msg.hasMedia) return null;
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                // المحاولة بالطريقة العادية أولاً
                const media = await withTimeout(msg.downloadMedia(), 90000, 'downloadMedia');
                if (media) return media;
                console.log(`⚠️ محاولة ${attempt}/${maxRetries}: downloadMedia أعاد null`);
            } catch (err) {
                console.log(`⚠️ محاولة ${attempt}/${maxRetries}: خطأ في طريقة downloadMedia العادية: ${err.message || err}`);
            }

            // إذا فشلت الطريقة العادية، نجرب الطريقة البديلة المباشرة (فك التشفير اليدوي)
            try {
                if (msg._data) {
                    console.log(`🔄 محاولة ${attempt}/${maxRetries}: جاري تحميل الميديا بالطريقة المباشرة البديلة...`);
                    const mediaDirect = await withTimeout(downloadMediaDirect(msg._data), 90000, 'downloadMediaDirect');
                    if (mediaDirect) {
                        console.log(`✅ تم تحميل الميديا وتفكيكها بنجاح عبر الطريقة البديلة!`);
                        return mediaDirect;
                    }
                }
            } catch (directErr) {
                console.log(`❌ محاولة ${attempt}/${maxRetries}: فشلت الطريقة البديلة أيضاً: ${directErr.message || directErr}`);
            }

            if (attempt < maxRetries) {
                await this._sleep(delayMs);
            }
        }
        return null;
    }

    _isRetryableError(msg) {
        const retryable = ['timeout', 'aborted', '500', '502', '503', 'ECONNREFUSED', 'ECONNRESET', '119'];
        return retryable.some(keyword => msg.toLowerCase().includes(keyword.toLowerCase()));
    }

    _sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * جلب ومعالجة الرسائل غير المقروءة عند بدء تشغيل البوت لتلافي فترة التوقف
     */
    async processUnreadMessages() {
        if (this.isSyncingMessages) {
            console.log('⏳ مزامنة الرسائل غير المقروءة قيد التنفيذ بالفعل...');
            return;
        }
        if (!this.isClientReady || !this.client?.pupPage || this.client.pupPage.isClosed()) {
            console.log('⚠️ لا يمكن فحص الرسائل: عميل واتساب غير جاهز أو الصفحة مغلقة.');
            return;
        }

        this.isSyncingMessages = true;
        try {
            console.log('🔄 جاري فحص الرسائل غير المقروءة والرسائل الفائتة أثناء توقف البوت...');

            // الانتظار حتى تكتمل مزامنة المحادثات من خادم واتساب ويب
            let stats = { total: 0, unread: 0 };
            for (let i = 0; i < 6; i++) {
                if (!this.isClientReady || !this.client?.pupPage || this.client.pupPage.isClosed()) {
                    console.log('⚠️ توقف فحص المحادثات: انقطع اتصال واتساب.');
                    return;
                }

                try {
                    stats = await this.client.pupPage.evaluate(() => {
                        const ChatCollection = (window.require && window.require('WAWebCollections')?.Chat) || window.Store?.Chat;
                        if (!ChatCollection || typeof ChatCollection.getModelsArray !== 'function') return { total: 0, unread: 0 };
                        const chats = ChatCollection.getModelsArray();
                        const unread = chats.filter(c => c && c.unreadCount > 0).length;
                        return { total: chats.length, unread };
                    });
                } catch (evalErr) {
                    console.log(`⚠️ تعذر تقييم حالة المحادثات (${i + 1}/6):`, evalErr.message);
                    break;
                }

                console.log(`📊 فحص مزامنة المحادثات (${i + 1}/6): الإجمالي المحمل=${stats.total}, غير المقروءة=${stats.unread}`);

                if (stats.total > 0) {
                    console.log('⏳ تم رصد المحادثات. ننتظر 5 ثوانٍ إضافية لاكتمال مزامنة العدادات...');
                    await this._sleep(5000);
                    break;
                }
                await this._sleep(5000);
            }

            if (!this.isClientReady || !this.client?.pupPage || this.client.pupPage.isClosed()) {
                return;
            }

            // جلب كل المجموعات المراقبة النشطة في الحساب
            let groupsToSync = [];
            try {
                groupsToSync = await this.client.pupPage.evaluate((monitoredGroups) => {
                    const ChatCollection = (window.require && window.require('WAWebCollections')?.Chat) || window.Store?.Chat;
                    if (!ChatCollection || typeof ChatCollection.getModelsArray !== 'function') return [];

                    return ChatCollection.getModelsArray()
                        .filter(c => {
                            if (!c || !c.id) return false;
                            const isGrp = (c.id._serialized && c.id._serialized.endsWith('@g.us')) ||
                                c.id.server === 'g.us' ||
                                Boolean(c.groupMetadata);
                            return isGrp && !c.isNewsletter && !c.isChannel;
                        })
                        .map(c => ({
                            id: c.id?._serialized || c.id,
                            name: c.formattedTitle || c.name || c.contact?.name || c.contact?.pushname || 'Unknown Group',
                            unreadCount: c.unreadCount || 0
                        }))
                        .filter(g => {
                            if (monitoredGroups === 'all') return true;
                            const groups = Array.isArray(monitoredGroups) ? monitoredGroups : monitoredGroups.split(',').map(name => name.trim());
                            return groups.includes(g.id) || groups.includes(g.name);
                        });
                }, this.monitoredGroups);
            } catch (grpListErr) {
                console.error('⚠️ خطأ أثناء جلب قائمة المجموعات:', grpListErr.message);
                return;
            }

            if (!groupsToSync || groupsToSync.length === 0) {
                console.log('📝 لا توجد مجموعات مراقبة للمزامنة.');
                return;
            }

            let totalProcessed = 0;
            const syncLimit = 100; // فحص آخر 100 رسالة في كل مجموعة
            const db = require('./database');
            const Message = require('whatsapp-web.js/src/structures/Message');

            for (const group of groupsToSync) {
                // التحقق قبل كل مجموعة: إذا انقطع الاتصال أو أُغلق المتصفح نتوقف فوراً!
                if (!this.isClientReady || !this.client?.pupPage || this.client.pupPage.isClosed()) {
                    console.log('⚠️ تم إيقاف مزامنة المجموعات: انقطع اتصال واتساب.');
                    break;
                }

                const groupId = group.id;
                const groupName = group.name;

                // حفظ المجموعة في قاعدة البيانات فوراً
                try {
                    db.saveGroup(groupId, groupName, group.unreadCount || 0);
                } catch (e) { }

                // تحديد عدد الرسائل المطلوب فحصها:
                // إذا كانت هناك رسائل غير مقروءة، نفحصها بدقة ونحمل السابقة إن لزم
                // وإلا نفحص فقط آخر الرسائل المحملة بالذاكرة لتوفير المعالج والذاكرة
                const hasUnread = (group.unreadCount || 0) > 0;
                const limit = hasUnread ? Math.min(100, Math.max(20, (group.unreadCount || 0) + 5)) : 20;

                console.log(`🔄 جاري فحص ومزامنة ${hasUnread ? 'رسائل غير مقروءة' : 'آخر الرسائل'} (${limit}) في المجموعة: ${groupName}...`);

                try {
                    const rawMsgs = await withTimeout(this.client.pupPage.evaluate(async (chatId, limit, hasUnread) => {
                        const WidFactory = window.require?.('WAWebWidFactory');
                        const ChatCol = (window.require && window.require('WAWebCollections')?.Chat) || window.Store?.Chat;
                        const FindChat = window.require?.('WAWebFindChatAction');
                        const chatWid = WidFactory ? WidFactory.createWid(chatId) : chatId;
                        let chat = ChatCol ? ChatCol.get(chatWid) : null;
                        if (!chat && FindChat) {
                            chat = (await FindChat.findOrCreateLatestChat(chatWid))?.chat;
                        }

                        if (!chat || !chat.msgs) return [];

                        const msgFilter = (m) => {
                            if (!m || m.isNotification) return false;
                            return true;
                        };

                        let msgs = chat.msgs.getModelsArray ? chat.msgs.getModelsArray().filter(msgFilter) : [];

                        // تحميل الرسائل السابقة فقط إذا كانت هناك رسائل غير مقروءة تتجاوز ما في الذاكرة
                        if (hasUnread && msgs.length < limit) {
                            let attempts = 0;
                            const ChatLoad = window.require?.('WAWebChatLoadMessages');
                            while (msgs.length < limit && attempts < 3 && ChatLoad) {
                                attempts++;
                                const loadedMessages = await ChatLoad.loadEarlierMsgs({ chat });
                                if (!loadedMessages || !loadedMessages.length) break;
                                msgs = [...loadedMessages.filter(msgFilter), ...msgs];
                            }
                        }

                        const slicedMsgs = msgs.slice(-limit);
                        return slicedMsgs.map(m => {
                            try {
                                return window.WWebJS.getMessageModel(m);
                            } catch (e) {
                                return null;
                            }
                        }).filter(Boolean);
                    }, groupId, limit, hasUnread), 90000, `sync group ${groupName}`);

                    // صور HD المزدوجة: إذا كانت نسخة HD موجودة ضمن نفس الدفعة نتخطى النسخة العادية (الأب)
                    const hdParentsInBatch = new Set(
                        rawMsgs.map(m => WhatsAppBot.getHdParentId(m)).filter(Boolean)
                    );

                    let groupProcessedCount = 0;
                    for (const rawMsg of rawMsgs) {
                        if (rawMsg?.id?.id && hdParentsInBatch.has(rawMsg.id.id)) {
                            const pid = rawMsg.id._serialized;
                            if (pid && !db.isMessageProcessed(pid)) {
                                console.log(`⏭️ تخطي نسخة عادية لها نسخة HD: ${rawMsg.id.id}`);
                                db.markMessageProcessed(pid, groupId);
                            }
                            continue;
                        }
                        // تحقق أيضاً أثناء معالجة الرسائل
                        if (!this.isClientReady || !this.client?.pupPage || this.client.pupPage.isClosed()) {
                            console.log('⚠️ تم إيقاف معالجة الرسائل: انقطع اتصال واتساب.');
                            break;
                        }

                        const msgId = rawMsg.id?._serialized;
                        if (!msgId) continue;

                        // تخطي الرسالة إذا تم معالجتها مسبقاً وتخزينها في قاعدة البيانات
                        // (أو استلمها المستمع المباشر للتو وما زالت قيد المعالجة)
                        if (this._isDuplicateMessage(msgId)) {
                            continue;
                        }

                        // تخطي الرسائل الإدارية وتوثيقها فوراً لمنع تكرارها مستقبلاً
                        const ignoredTypes = ['message_history_notice', 'notification_template', 'e2e_notification', 'call_log', 'gp2', 'protocol', 'revoked'];
                        if (ignoredTypes.includes(rawMsg.type)) {
                            db.markMessageProcessed(msgId, groupId);
                            continue;
                        }

                        try {
                            const msg = new Message(this.client, rawMsg);
                            await withTimeout(this._handleMessage(msg, true), 3 * 60 * 1000, 'handle historic message');
                            groupProcessedCount++;
                            totalProcessed++;
                        } catch (msgErr) {
                            console.error(`❌ خطأ أثناء معالجة رسالة سابقة:`, msgErr.message || msgErr);
                        } finally {
                            db.markMessageProcessed(msgId, groupId);
                        }
                    }

                    if (groupProcessedCount > 0) {
                        console.log(`✅ تم معالجة وأرشفة ${groupProcessedCount} رسالة/صورة فائتة في المجموعة: ${groupName}`);
                    }

                    // وضع علامة مقروءة للمجموعة
                    if (group.unreadCount > 0 && this.isClientReady && this.client?.pupPage && !this.client.pupPage.isClosed()) {
                        await this.client.pupPage.evaluate(async (chatId) => {
                            return await window.WWebJS.sendSeen(chatId);
                        }, groupId).catch(() => { });
                    }

                } catch (grpErr) {
                    console.error(`❌ فشل مزامنة الرسائل للمجموعة ${groupName}:`, grpErr.message || grpErr);
                    // إذا كان الخطأ بسبب تدمير السياق أو قطع الاتصال، نوقف الدوران
                    if (grpErr.message && (grpErr.message.includes('destroyed') || grpErr.message.includes('Target closed') || grpErr.message.includes('Session closed'))) {
                        console.log('⚠️ انقطع سياق التصفح أثناء المزامنة — إيقاف الدوران.');
                        break;
                    }
                }
            }

            if (totalProcessed > 0) {
                console.log(`✅ تم الانتهاء من فحص ومزامنة المجموعات. إجمالي ما تم معالجته وأرشفته: ${totalProcessed} رسالة/ملف.`);
            } else {
                console.log('📝 تم فحص المجموعات، ولم يتم العثور على أي رسائل أو ميديا فائتة غير مؤرشفة.');
            }
        } catch (error) {
            console.error('❌ خطأ أثناء فحص الرسائل غير المقروءة:');
            console.error(error instanceof Error ? (error.stack || error.message) : error);
        } finally {
            this.isSyncingMessages = false;
        }
    }

    /**
     * إغلاق البوت والعميل بشكل آمن
     */
    async destroy() {
        this.isDestroyed = true;
        this.isClientReady = false;
        if (this._reconnectTimeout) {
            clearTimeout(this._reconnectTimeout);
            this._reconnectTimeout = null;
        }
        if (this._initRetryTimeout) {
            clearTimeout(this._initRetryTimeout);
            this._initRetryTimeout = null;
        }
        if (this._unreadSyncTimeout) {
            clearTimeout(this._unreadSyncTimeout);
            this._unreadSyncTimeout = null;
        }
        if (this.client) {
            await this._closeClient(this.client);
            this.client = null;
        }
        this._setState('stopped');
    }

    /**
     * إغلاق عميل ومتصفحه مع مهلة، ثم قتل عملية Chrome إن لم تُغلق
     * (يمنع بقاء متصفحات معلّقة تستهلك الذاكرة)
     */
    async _closeClient(client) {
        const browser = client.pupBrowser;
        const chromeProcess = browser && typeof browser.process === 'function' ? browser.process() : null;
        try {
            client.removeAllListeners();
            if (browser && typeof browser.close === 'function') {
                await withTimeout(browser.close(), 15000, 'browser.close').catch(() => { });
            }
            if (typeof client.destroy === 'function') {
                await withTimeout(client.destroy(), 10000, 'client.destroy').catch(() => { });
            }
        } catch (e) {
            console.log('⚠️ خطأ أثناء تدمير العميل السابق:', e.message);
        }
        if (chromeProcess && chromeProcess.exitCode === null && !chromeProcess.killed) {
            try {
                chromeProcess.kill('SIGKILL');
                console.log('🔪 تم إنهاء عملية Chrome المعلّقة');
            } catch (e) { }
        }
    }

    /**
     * فحص صحة العميل — يستدعيه الـ Watchdog
     * @returns {Promise<{ok:boolean, reason?:string}>}
     */
    async checkHealth() {
        if (this.isDestroyed || this.manualDisconnect) return { ok: true };
        if (this.isReconnecting || this.connectionState === 'recovering') return { ok: true };

        const page = this.client?.pupPage;
        const inState = Date.now() - this.stateSince;

        if (this.connectionState === 'starting' || this.connectionState === 'disconnected') {
            // لم يصل إلى جاهز أو QR خلال 5 دقائق => عالق
            if (inState > 5 * 60 * 1000) return { ok: false, reason: `stuck_${this.connectionState}` };
            return { ok: true };
        }

        if (!page || page.isClosed()) {
            return { ok: false, reason: 'page_closed' };
        }

        // الصفحة يجب أن تستجيب خلال 30 ثانية
        try {
            await withTimeout(page.evaluate(() => 1), 30000, 'page ping');
        } catch (e) {
            return { ok: false, reason: `page_unresponsive: ${e.message}` };
        }

        if (this.connectionState === 'ready') {
            try {
                const state = await withTimeout(this.client.getState(), 30000, 'getState');
                if (state && state !== 'CONNECTED' && state !== 'OPENING' && state !== 'PAIRING') {
                    return { ok: false, reason: `wa_state_${state}` };
                }
                // تصحيح ذاتي: واتساب متصل فعلياً لكن العلم يقول غير جاهز
                if (state === 'CONNECTED' && !this.isClientReady) {
                    console.log('🩹 [Health] واتساب متصل لكن الحالة كانت "غير جاهز" — تم التصحيح');
                    this.isClientReady = true;
                    this.emit('status', { ready: true, has_qr: false });
                }
            } catch (e) {
                return { ok: false, reason: `getState_failed: ${e.message}` };
            }
        }
        return { ok: true };
    }

    getStatusSnapshot() {
        return {
            state: this.connectionState,
            state_since: new Date(this.stateSince).toISOString(),
            last_ready_at: this.lastReadyAt ? new Date(this.lastReadyAt).toISOString() : null,
            last_message_at: this.lastMessageAt ? new Date(this.lastMessageAt).toISOString() : null,
            last_disconnect_reason: this.lastDisconnectReason,
            queue_size: this.uploadQueue.length,
            queue_processing: this.isProcessing,
        };
    }
}

module.exports = WhatsAppBot;
