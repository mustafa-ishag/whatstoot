/**
 * Watchdog - حارس يمنع البوت من التعليق
 *
 * كل دقيقة:
 *  1. يفحص استجابة صفحة واتساب وحالة الاتصال؛ عند فشل فحصين متتاليين يعيد تشغيل المتصفح.
 *  2. يقيس تأخر حلقة الأحداث (Event Loop) لاكتشاف أي تجمد داخل Node.
 *  3. يراقب ذاكرة الخدمة (Node + Chrome)؛ إذا تضخمت يعيد تشغيل المتصفح بهدوء.
 *  4. إذا فشل الاسترجاع مرات متكررة يُنهي العملية ليعيد systemd تشغيلها نظيفة.
 *
 * التعليق الكامل لعملية Node (حين لا يستطيع هذا الحارس العمل) يكتشفه
 * سكربت deploy/healthcheck.sh عبر مؤقت systemd من خارج العملية.
 */

const fs = require('fs');

const CHECK_INTERVAL_MS = 60 * 1000;
const FAILS_BEFORE_RECOVERY = 2;
const RECOVERY_WINDOW_MS = 30 * 60 * 1000;
const MAX_RECOVERIES_IN_WINDOW = 4;
const MEMORY_RECYCLE_COOLDOWN_MS = 6 * 60 * 60 * 1000;

class Watchdog {
    constructor(bot, logger, options = {}) {
        this.bot = bot;
        this.logger = logger;
        this.memorySoftLimitMb = options.memorySoftLimitMb || 2200;
        this.timer = null;
        this.lagTimer = null;
        this.consecutiveFails = 0;
        this.recoveries = []; // طوابع زمنية
        this.lastCheckAt = null;
        this.lastCheckResult = null;
        this.lastMemoryRecycleAt = 0;
        this.maxLagMs = 0;
        this.lastLagMs = 0;
        this.running = false;
        this.cgroupMemoryFile = this._findCgroupMemoryFile();
    }

    start() {
        if (this.timer) return;
        this._startLagMonitor();
        this.timer = setInterval(() => this.tick().catch(e => {
            this.logger.error('Watchdog tick error: ' + e.message);
        }), CHECK_INTERVAL_MS);
        console.log('🛡️ [Watchdog] تم تفعيل حارس منع التعليق (فحص كل 60 ثانية)');
    }

    stop() {
        if (this.timer) clearInterval(this.timer);
        if (this.lagTimer) clearInterval(this.lagTimer);
        this.timer = null;
        this.lagTimer = null;
    }

    _startLagMonitor() {
        let last = Date.now();
        this.lagTimer = setInterval(() => {
            const now = Date.now();
            const lag = Math.max(0, now - last - 1000);
            last = now;
            this.lastLagMs = lag;
            if (lag > this.maxLagMs) this.maxLagMs = lag;
            if (lag > 5000) {
                console.warn(`⚠️ [Watchdog] تأخر في حلقة الأحداث: ${lag}ms`);
            }
        }, 1000);
        if (this.lagTimer.unref) this.lagTimer.unref();
    }

    async tick() {
        if (this.running) return;
        this.running = true;
        try {
            this.lastCheckAt = Date.now();
            const result = await this.bot.checkHealth();
            this.lastCheckResult = result;

            if (result.ok) {
                this.consecutiveFails = 0;
            } else {
                this.consecutiveFails++;
                console.warn(`⚠️ [Watchdog] فحص صحة فاشل (${this.consecutiveFails}/${FAILS_BEFORE_RECOVERY}): ${result.reason}`);
                if (this.consecutiveFails >= FAILS_BEFORE_RECOVERY) {
                    this.consecutiveFails = 0;
                    await this._recover(result.reason);
                }
            }

            this._checkMemory();
            this.maxLagMs = 0; // إعادة ضبط القياس لكل دقيقة
        } finally {
            this.running = false;
        }
    }

    async _recover(reason) {
        const now = Date.now();
        this.recoveries = this.recoveries.filter(t => now - t < RECOVERY_WINDOW_MS);

        if (this.recoveries.length >= MAX_RECOVERIES_IN_WINDOW) {
            const msg = `Watchdog: ${this.recoveries.length} recoveries in 30 min without success — restarting process`;
            console.error('💀 ' + msg);
            this.logger.error(msg);
            // systemd سيعيد تشغيل الخدمة (Restart=always)
            setTimeout(() => process.exit(1), 2000);
            return;
        }

        this.recoveries.push(now);
        this.logger.warning(`Watchdog recovering WhatsApp: ${reason}`);
        await this.bot.recover(`watchdog: ${reason}`);
    }

    _checkMemory() {
        const mb = this.getServiceMemoryMb();
        if (!mb || mb < this.memorySoftLimitMb) return;
        if (Date.now() - this.lastMemoryRecycleAt < MEMORY_RECYCLE_COOLDOWN_MS) return;
        // لا نعيد التشغيل أثناء رفع ملفات أو قبل اتصال كامل
        if (this.bot.isProcessing || this.bot.connectionState !== 'ready') return;

        this.lastMemoryRecycleAt = Date.now();
        const msg = `Service memory ${mb}MB > ${this.memorySoftLimitMb}MB — recycling WhatsApp browser`;
        console.warn('🧹 [Watchdog] ' + msg);
        this.logger.warning(msg);
        this.bot.recover('memory_high').catch(() => { });
    }

    _findCgroupMemoryFile() {
        try {
            if (process.platform !== 'linux') return null;
            const line = fs.readFileSync('/proc/self/cgroup', 'utf8').split('\n').find(l => l.startsWith('0::'));
            if (!line) return null;
            const file = `/sys/fs/cgroup${line.slice(3).trim()}/memory.current`;
            return fs.existsSync(file) ? file : null;
        } catch (e) {
            return null;
        }
    }

    /**
     * ذاكرة الخدمة كاملة (Node + Chrome) بالميغابايت — "working set" = الاستخدام ناقص كاش الملفات غير النشط.
     * memory.current يحسب أيضاً كاش القرص (قراءة/كتابة الصور وكاش الوسائط) وهو قابل للتحرير فوراً،
     * فلو اعتمدنا عليه لأعدنا تشغيل متصفح واتساب بلا داعٍ.
     */
    getServiceMemoryMb() {
        try {
            if (this.cgroupMemoryFile) {
                const current = Number(fs.readFileSync(this.cgroupMemoryFile, 'utf8'));
                let inactiveFile = 0;
                try {
                    const stat = fs.readFileSync(this.cgroupMemoryFile.replace(/memory\.current$/, 'memory.stat'), 'utf8');
                    const m = stat.match(/^inactive_file (\d+)$/m);
                    if (m) inactiveFile = Number(m[1]);
                } catch (e) { }
                return Math.round(Math.max(0, current - inactiveFile) / (1024 * 1024));
            }
        } catch (e) { }
        return Math.round(process.memoryUsage().rss / (1024 * 1024));
    }

    snapshot() {
        const now = Date.now();
        return {
            last_check_at: this.lastCheckAt ? new Date(this.lastCheckAt).toISOString() : null,
            last_check_ok: this.lastCheckResult ? this.lastCheckResult.ok : null,
            last_check_reason: this.lastCheckResult?.reason || null,
            recoveries_last_30m: this.recoveries.filter(t => now - t < RECOVERY_WINDOW_MS).length,
            event_loop_lag_ms: this.lastLagMs,
            service_memory_mb: this.getServiceMemoryMb(),
            memory_soft_limit_mb: this.memorySoftLimitMb,
        };
    }
}

module.exports = Watchdog;
