/**
 * MediaCache — كاش محلي سريع لملفات السينولجي على قرص السيرفر
 *
 * الاتصال بالسينولجي يمر عبر QuickConnect (relay) وهو بطيء (1-3 ثوانٍ لكل ملف)،
 * وواجهة المصغّرات في السينولجي لا تفيد (BMP بحجم ~350KB للصغير، ولا مصغّرات للفيديو).
 * هذا الكاش:
 *  - يجلب كل ملف من السينولجي مرة واحدة فقط ويحفظه على القرص (مع دمج الطلبات المتزامنة لنفس الملف)
 *  - يولّد مصغّرات WebP حقيقية: صغير (s ≈ 15-30KB للشبكة) وكبير (l حتى 2048px للعارض)
 *  - يخزّن كل ملف يُرفع من البوت لحظة رفعه من نسخته المحلية (بدون أي جلب من السينولجي)
 *  - يسخّن صور الأيام الأخيرة في الخلفية (الأحدث أولاً) ويتوقف مؤقتاً أثناء انشغال البوت
 *  - يحذف الأقدم تلقائياً عند تجاوز الحد الأقصى للمساحة (الأصول أولاً ثم المصغّرات)
 *
 * المفتاح = مسار الملف في السينولجي (أسماء الملفات فريدة ولا يتغير محتواها بعد الرفع؛
 * وعند نقل ملف ننقل ملفات الكاش معه).
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

let sharp = null;
try {
    sharp = require('sharp');
    sharp.cache(false);
    sharp.concurrency(1); // سيرفر بمعالج واحد: لا نزاحم واتساب
} catch (e) {
    sharp = null;
}

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.heic', '.heif', '.avif']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.3gp', '.webm', '.mkv', '.m4v', '.avi']);

const VARIANTS = {
    s: { size: 480, quality: 70 },   // شبكة المعرض
    l: { size: 2048, quality: 80 },  // العارض (جودة شبه أصلية وحجم أصغر بكثير)
};

const MIME = {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
    '.webp': 'image/webp', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff',
    '.heic': 'image/heic', '.heif': 'image/heif', '.avif': 'image/avif',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.3gp': 'video/3gpp', '.webm': 'video/webm',
    '.mkv': 'video/x-matroska', '.m4v': 'video/mp4', '.avi': 'video/x-msvideo',
    '.pdf': 'application/pdf',
};

const HOUR = 3600 * 1000;
const GB = 1024 ** 3;
const MAX_INGEST_BYTES = 300 * 1024 * 1024;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * محدد تزامن بثلاث أولويات:
 *  high = طلبات المستخدم، mid = تجهيز مسبق عند فتح أمر عمل، low = التسخين بالخلفية (بحد أقصى lowMax)
 */
class PriorityLimiter {
    constructor(max, lowMax) {
        this.max = max;
        this.lowMax = lowMax;
        this.active = 0;
        this.lowActive = 0;
        this.queues = { high: [], mid: [], low: [] };
    }

    run(fn, priority = 'high') {
        return new Promise((resolve, reject) => {
            (this.queues[priority] || this.queues.high).push({ fn, resolve, reject, low: priority === 'low' });
            this._next();
        });
    }

    _next() {
        while (this.active < this.max) {
            let job = this.queues.high.shift() || this.queues.mid.shift();
            if (!job && this.lowActive < this.lowMax) job = this.queues.low.shift();
            if (!job) return;
            this.active++;
            if (job.low) this.lowActive++;
            Promise.resolve()
                .then(job.fn)
                .then(job.resolve, job.reject)
                .finally(() => {
                    this.active--;
                    if (job.low) this.lowActive--;
                    this._next();
                });
        }
    }

    get pending() {
        return this.queues.high.length + this.queues.mid.length + this.queues.low.length;
    }
}

class MediaCache {
    constructor() {
        this.enabled = false;
        this.inflight = new Map();
        this.nas = new PriorityLimiter(6, 2);
        this.cpu = new PriorityLimiter(1, 1);
        this.stats = { hits: 0, misses: 0, nasFetches: 0, nasErrors: 0, nasMs: 0, ingested: 0, generated: 0, evicted: 0, warmed: 0 };
        this.warming = false;
        this.timers = [];
        this.totalBytes = null;
        this.moveListeners = [];
    }

    /**
     * @param {object} opts
     * @param {string} opts.baseDir
     * @param {*} opts.uploader - SynologyUploader (downloadToFile / downloadFile / upload / moveFile)
     * @param {*} [opts.logger]
     * @param {number} [opts.maxBytes] - الحد الأقصى لحجم الكاش
     * @param {number} [opts.minFreeBytes] - لا نترك القرص بأقل من هذه المساحة الحرة
     * @param {() => boolean} [opts.isBusy] - إيقاف التسخين مؤقتاً أثناء انشغال البوت بالرفع
     * @param {string[]} [opts.legacyDirs] - مجلدات كاش قديمة تُحذف بالخلفية
     */
    init({ baseDir, uploader, logger, maxBytes, minFreeBytes, isBusy, legacyDirs = [] }) {
        this.baseDir = baseDir;
        this.uploader = uploader;
        this.logger = logger;
        this.maxBytes = maxBytes || 12 * GB;
        this.minFreeBytes = minFreeBytes || 8 * GB;
        this.isBusy = isBusy || (() => false);
        fs.mkdirSync(this.baseDir, { recursive: true });
        this.enabled = !!(uploader && (uploader.downloadToFile || uploader.downloadFile));
        if (!this.enabled) return this;

        this._hookUploader();

        for (const dir of legacyDirs) {
            fsp.rm(dir, { recursive: true, force: true }).catch(() => { });
        }
        return this;
    }

    /**
     * كل ملف يُرفع للسينولجي يُنسخ للكاش قبل حذف نسخته المؤقتة، وكل نقل ينقل الكاش معه —
     * بدون تعديل أماكن الرفع/النقل المتعددة (البوت، الطابور، البريد، لوحة التحكم).
     */
    _hookUploader() {
        const up = this.uploader;
        if (up.__mediaCacheHooked) return;
        up.__mediaCacheHooked = true;

        if (typeof up.upload === 'function') {
            const origUpload = up.upload.bind(up);
            up.upload = async (localPath, folderPath, fileName, ...rest) => {
                const result = await origUpload(localPath, folderPath, fileName, ...rest);
                const remote = (result && result.id) || (folderPath && fileName ? `${folderPath}/${fileName}` : null);
                await this.ingestLocal(remote, localPath);
                return result;
            };
        }

        if (typeof up.moveFile === 'function') {
            const origMove = up.moveFile.bind(up);
            up.moveFile = async (sourcePath, destFolder, ...rest) => {
                const result = await origMove(sourcePath, destFolder, ...rest);
                if (sourcePath && destFolder) {
                    this.rekey(sourcePath, `${destFolder}/${path.posix.basename(String(sourcePath))}`).catch(() => { });
                }
                for (const fn of this.moveListeners) {
                    try { fn(sourcePath, destFolder); } catch (e) { /* تجاهل */ }
                }
                return result;
            };
        }
    }

    // ---------- مسارات ومفاتيح ----------

    key(remotePath) {
        return crypto.createHash('sha1').update(String(remotePath)).digest('hex');
    }

    _file(key, variant) {
        return path.join(this.baseDir, key.slice(0, 2), `${key}.${variant}`);
    }

    _tmp(file) {
        return `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    }

    static ext(p) {
        return path.extname(String(p || '')).toLowerCase();
    }

    static isImage(p) {
        return IMAGE_EXT.has(MediaCache.ext(p));
    }

    static isVideo(p) {
        return VIDEO_EXT.has(MediaCache.ext(p));
    }

    static isPdf(p) {
        return MediaCache.ext(p) === '.pdf';
    }

    static mimeOf(p) {
        return MIME[MediaCache.ext(p)] || 'application/octet-stream';
    }

    static variantFor(size) {
        const s = String(size || 'small').toLowerCase();
        return (s === 'large' || s === 'xl' || s === 'l' || s === 'big') ? 'l' : 's';
    }

    async _exists(file) {
        try {
            const st = await fsp.stat(file);
            return st.size > 0 ? st : null;
        } catch (e) {
            return null;
        }
    }

    /** علامة نصية صالحة لمدة محددة (مثل: تعذر توليد مصغّر لهذا الملف) */
    async _marker(file, maxAgeMs) {
        const st = await this._exists(file);
        return !!(st && Date.now() - st.mtimeMs < maxAgeMs);
    }

    async _writeAtomic(file, data) {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        const tmp = this._tmp(file);
        try {
            await fsp.writeFile(tmp, data);
            await fsp.rename(tmp, file);
        } catch (e) {
            await fsp.unlink(tmp).catch(() => { });
            throw e;
        }
    }

    /** تحديث وقت الاستخدام (لاختيار الأقدم عند التنظيف) — مرة كل 6 ساعات كحد أقصى */
    _touch(file, st) {
        if (st && Date.now() - st.mtimeMs < 6 * HOUR) return;
        const now = new Date();
        fsp.utimes(file, now, now).catch(() => { });
    }

    _single(flightKey, factory) {
        if (this.inflight.has(flightKey)) return this.inflight.get(flightKey);
        const p = Promise.resolve()
            .then(factory)
            .finally(() => this.inflight.delete(flightKey));
        this.inflight.set(flightKey, p);
        return p;
    }

    // ---------- الجلب والتوليد ----------

    async _download(remotePath, destFile) {
        await fsp.mkdir(path.dirname(destFile), { recursive: true });
        const tmp = this._tmp(destFile);
        try {
            if (typeof this.uploader.downloadToFile === 'function') {
                await this.uploader.downloadToFile(remotePath, tmp);
            } else {
                const { buffer } = await this.uploader.downloadFile(remotePath);
                if (!buffer || !buffer.length) throw new Error('empty file');
                await fsp.writeFile(tmp, buffer);
            }
            await fsp.rename(tmp, destFile);
        } catch (e) {
            await fsp.unlink(tmp).catch(() => { });
            throw e;
        }
    }

    /** الأصل على القرص — يُجلب من السينولجي مرة واحدة فقط مهما تعددت الطلبات */
    _ensureOriginal(remotePath, priority = 'high') {
        const key = this.key(remotePath);
        const oFile = this._file(key, 'o');
        return this._single(`o:${key}`, async () => {
            if (await this._exists(oFile)) return oFile;
            await this.nas.run(async () => {
                if (await this._exists(oFile)) return;
                const t0 = Date.now();
                this.stats.nasFetches++;
                try {
                    await this._download(remotePath, oFile);
                    this.stats.nasMs += Date.now() - t0;
                } catch (e) {
                    this.stats.nasErrors++;
                    throw e;
                }
            }, priority);
            return oFile;
        });
    }

    /** توليد مصغّر واحد (s أو l) من الأصل المخزّن */
    _ensureVariant(key, oFile, variant, priority = 'high') {
        const out = this._file(key, `${variant}.webp`);
        return this._single(`v:${variant}:${key}`, async () => {
            if (await this._exists(out)) return true;
            if (!sharp) return false;
            const failMarker = this._file(key, 'nothumb');
            if (await this._marker(failMarker, 7 * 24 * HOUR)) return false;
            const cfg = VARIANTS[variant];
            return this.cpu.run(async () => {
                if (await this._exists(out)) return true;
                try {
                    const data = await sharp(oFile, { failOn: 'none', limitInputPixels: 100 * 1000 * 1000, sequentialRead: true })
                        .rotate()
                        .resize({ width: cfg.size, height: cfg.size, fit: 'inside', withoutEnlargement: true })
                        .webp({ quality: cfg.quality, effort: 2 })
                        .toBuffer();
                    await this._writeAtomic(out, data);
                    this.stats.generated++;
                    return true;
                } catch (e) {
                    // صيغة لا يدعمها sharp (مثل HEIC) أو ملف تالف: نكتفي بالأصل
                    await this._writeAtomic(failMarker, String(e.message || 'unsupported')).catch(() => { });
                    return false;
                }
            }, priority);
        });
    }

    // ---------- واجهة الاستخدام ----------

    /** هل الأصل موجود محلياً؟ (فحص سريع متزامن — للفيديو في قائمة الملفات) */
    hasOriginalSync(remotePath) {
        if (!this.enabled || !remotePath) return false;
        try {
            return fs.statSync(this._file(this.key(remotePath), 'o')).size > 0;
        } catch (e) {
            return false;
        }
    }

    /**
     * ملف الأصل على القرص (يُجلب من السينولجي عند أول طلب فقط)
     * @returns {Promise<{file: string, contentType: string, cached: boolean}>}
     */
    async getOriginal(remotePath, { priority = 'high' } = {}) {
        const oFile = this._file(this.key(remotePath), 'o');
        const st = await this._exists(oFile);
        if (st) {
            this.stats.hits++;
            this._touch(oFile, st);
            return { file: oFile, contentType: MediaCache.mimeOf(remotePath), cached: true };
        }
        this.stats.misses++;
        await this._ensureOriginal(remotePath, priority);
        return { file: oFile, contentType: MediaCache.mimeOf(remotePath), cached: false };
    }

    /**
     * مصغّر WebP حقيقي للصور.
     * @returns {Promise<{file: string, contentType: string, cached: boolean} | null>} null = لا يوجد مصغّر (فيديو/PDF)
     */
    async getThumb(remotePath, size = 'small', { priority = 'high' } = {}) {
        if (!MediaCache.isImage(remotePath)) return null;

        const variant = MediaCache.variantFor(size);
        const key = this.key(remotePath);
        const vFile = this._file(key, `${variant}.webp`);

        const st = await this._exists(vFile);
        if (st) {
            this.stats.hits++;
            this._touch(vFile, st);
            return { file: vFile, contentType: 'image/webp', cached: true };
        }

        this.stats.misses++;
        const oFile = await this._ensureOriginal(remotePath, priority);
        if (await this._ensureVariant(key, oFile, variant, priority)) {
            return { file: vFile, contentType: 'image/webp', cached: false };
        }
        // تعذر توليد مصغّر: نعرض الأصل
        return { file: oFile, contentType: MediaCache.mimeOf(remotePath), cached: false };
    }

    /**
     * تخزين ملف تم رفعه للتو من نسخته المحلية (بدون جلب من السينولجي).
     * المصغّر الصغير يُولّد بالخلفية بأولوية منخفضة.
     */
    async ingestLocal(remotePath, localPath) {
        if (!this.enabled || !remotePath || !localPath) return;
        try {
            const st = await fsp.stat(localPath);
            if (!st.size || st.size > MAX_INGEST_BYTES) return;
            const key = this.key(remotePath);
            const oFile = this._file(key, 'o');
            await fsp.mkdir(path.dirname(oFile), { recursive: true });
            const tmp = this._tmp(oFile);
            try {
                await fsp.copyFile(localPath, tmp);
                await fsp.rename(tmp, oFile);
            } catch (e) {
                await fsp.unlink(tmp).catch(() => { });
                throw e;
            }
            this.stats.ingested++;
            if (MediaCache.isImage(remotePath)) {
                this._ensureVariant(key, oFile, 's', 'low').catch(() => { });
            }
        } catch (e) {
            this.logger?.warning?.(`MediaCache ingest failed: ${e.message}`);
        }
    }

    /** بعد نقل ملف لمسار جديد في السينولجي: ننقل ملفات الكاش للمفتاح الجديد */
    async rekey(oldPath, newPath) {
        if (!this.enabled || !oldPath || !newPath || oldPath === newPath) return;
        const a = this.key(oldPath);
        const b = this.key(newPath);
        for (const v of ['o', 's.webp', 'l.webp']) {
            const from = this._file(a, v);
            if (!(await this._exists(from))) continue;
            const to = this._file(b, v);
            await fsp.mkdir(path.dirname(to), { recursive: true }).catch(() => { });
            await fsp.rename(from, to).catch(() => { });
        }
    }

    /** تجهيز المصغّرات الصغيرة مسبقاً (مثلاً عند فتح أمر عمل) دون انتظار */
    prefetch(remotePaths, { priority = 'mid', limit = 120 } = {}) {
        if (!this.enabled) return;
        let n = 0;
        for (const p of remotePaths) {
            if (n >= limit) break;
            if (!p || !MediaCache.isImage(p)) continue;
            n++;
            this._prefetchOne(p, priority).catch(() => { });
        }
    }

    async _prefetchOne(remotePath, priority) {
        const key = this.key(remotePath);
        if (await this._exists(this._file(key, 's.webp'))) return;
        if (await this._marker(this._file(key, 'nothumb'), 7 * 24 * HOUR)) return;
        const oFile = await this._ensureOriginal(remotePath, priority);
        await this._ensureVariant(key, oFile, 's', priority);
    }

    /** إشعار عند نقل ملف على السينولجي (لإبطال قوائم الملفات المخزّنة) */
    onMove(fn) {
        if (typeof fn === 'function') this.moveListeners.push(fn);
    }

    // ---------- التسخين والتنظيف بالخلفية ----------

    /**
     * تسخين مصغّرات الصور (وملفات PDF) الحديثة، الأحدث أولاً، بأولوية منخفضة.
     * @param {Array<{drive_id: string}>} rows
     */
    async warm(rows, { keepOriginalDays = 14 } = {}) {
        if (!this.enabled || this.warming) return;
        this.warming = true;
        const started = Date.now();
        const keepSince = Date.now() - keepOriginalDays * 24 * HOUR;
        let fetched = 0;
        let failed = 0;
        try {
            // الملفات الحديثة: نحتفظ بالأصل (للعارض الكبير وملفات PDF).
            // الأرشيف الأقدم: المصغّر فقط (~23KB) ثم نحذف الأصل، حتى يتسع القرص لكل الأرشيف.
            const queue = rows
                .filter(r => r.drive_id && (MediaCache.isImage(r.drive_id) || MediaCache.isPdf(r.drive_id)))
                .map(r => {
                    const t = r.uploaded_at ? Date.parse(String(r.uploaded_at).replace(' ', 'T') + 'Z') : NaN;
                    return { remotePath: r.drive_id, keepOriginal: !(t < keepSince) };
                })
                .filter(r => r.keepOriginal || MediaCache.isImage(r.remotePath));
            const worker = async () => {
                while (queue.length) {
                    while (this.isBusy()) await sleep(5000);
                    const { remotePath, keepOriginal } = queue.shift();
                    const key = this.key(remotePath);
                    try {
                        if (MediaCache.isImage(remotePath)) {
                            if (await this._exists(this._file(key, 's.webp'))) continue;
                            if (await this._marker(this._file(key, 'nothumb'), 7 * 24 * HOUR)) continue;
                            const oFile = this._file(key, 'o');
                            const hadOriginal = !!(await this._exists(oFile));
                            await this._ensureOriginal(remotePath, 'low');
                            await this._ensureVariant(key, oFile, 's', 'low');
                            // لا نحذف أصلاً طلبه مستخدم أو يُستخدم الآن لتوليد صورة كبيرة
                            if (!keepOriginal && !hadOriginal
                                && !this.inflight.has(`o:${key}`) && !this.inflight.has(`v:l:${key}`)) {
                                await fsp.unlink(oFile).catch(() => { });
                            }
                        } else {
                            if (await this._exists(this._file(key, 'o'))) continue;
                            await this._ensureOriginal(remotePath, 'low');
                        }
                        fetched++;
                        this.stats.warmed++;
                    } catch (e) {
                        failed++;
                        if (failed >= 25 && fetched === 0) {
                            queue.length = 0; // السينولجي غير متاح الآن — نعيد المحاولة في الدورة القادمة
                            break;
                        }
                    }
                    await sleep(100);
                }
            };
            await Promise.all([worker(), worker()]);
            if (fetched || failed) {
                const secs = Math.round((Date.now() - started) / 1000);
                this.logger?.info?.(`MediaCache warm: ${fetched} cached, ${failed} failed in ${secs}s`);
                console.log(`🖼 تسخين كاش الصور: ${fetched} ملف جاهز${failed ? `، ${failed} فشل` : ''} (${secs} ث)`);
            }
            await this.sweep();
        } finally {
            this.warming = false;
        }
    }

    /** حذف الأقدم عند تجاوز الحد: الأصول أولاً، ثم الصور الكبيرة، ثم المصغّرات */
    async sweep() {
        if (!this.enabled) return;
        const entries = [];
        let total = 0;
        let shards = [];
        try {
            shards = await fsp.readdir(this.baseDir);
        } catch (e) {
            return;
        }
        for (const shard of shards) {
            const dir = path.join(this.baseDir, shard);
            let names = [];
            try {
                names = await fsp.readdir(dir);
            } catch (e) {
                continue;
            }
            for (const name of names) {
                const file = path.join(dir, name);
                try {
                    const st = await fsp.stat(file);
                    if (name.includes('.tmp-')) {
                        if (Date.now() - st.mtimeMs > HOUR) await fsp.unlink(file).catch(() => { });
                        continue;
                    }
                    total += st.size;
                    const rank = name.endsWith('.o') ? 0 : name.endsWith('.l.webp') ? 1 : 2;
                    entries.push({ file, size: st.size, mtime: st.mtimeMs, rank });
                } catch (e) { /* حُذف أثناء الفحص */ }
            }
        }

        // الحد الفعلي = الأقل بين الحد المضبوط وما يترك مساحة حرة كافية على القرص
        let limit = this.maxBytes;
        try {
            const sf = await fsp.statfs(this.baseDir);
            const free = sf.bavail * sf.bsize;
            limit = Math.min(limit, Math.max(0, total + free - this.minFreeBytes));
        } catch (e) { /* statfs غير متاح */ }

        this.totalBytes = total;
        if (total <= limit) return;

        const target = limit * 0.85;
        entries.sort((a, b) => a.rank - b.rank || a.mtime - b.mtime);
        let removed = 0;
        for (const e of entries) {
            if (total <= target) break;
            try {
                await fsp.unlink(e.file);
                total -= e.size;
                removed++;
            } catch (err) { /* تجاهل */ }
        }
        this.totalBytes = total;
        this.stats.evicted += removed;
        this.logger?.info?.(`MediaCache sweep: removed ${removed} files, now ${(total / GB).toFixed(2)} GB`);
    }

    /**
     * تشغيل المهام الدورية
     * @param {() => Array<{drive_id: string}>} recentRows - ملفات حديثة للتسخين
     */
    startBackground(recentRows, { firstDelayMs = 90 * 1000, everyMs = 2 * HOUR, keepOriginalDays = 14 } = {}) {
        if (!this.enabled) return;
        const runWarm = () => {
            let rows = [];
            try {
                rows = recentRows() || [];
            } catch (e) {
                this.logger?.warning?.(`MediaCache warm query failed: ${e.message}`);
            }
            this.warm(rows, { keepOriginalDays }).catch(e => this.logger?.warning?.(`MediaCache warm error: ${e.message}`));
        };
        this.timers.push(setTimeout(runWarm, firstDelayMs));
        this.timers.push(setInterval(runWarm, everyMs));
        this.timers.push(setInterval(() => this.sweep().catch(() => { }), HOUR));
        for (const t of this.timers) if (t.unref) t.unref();
    }

    stop() {
        for (const t of this.timers) {
            clearTimeout(t);
            clearInterval(t);
        }
        this.timers = [];
    }

    snapshot() {
        const { nasFetches, nasMs } = this.stats;
        return {
            enabled: this.enabled,
            thumbnails: !!sharp,
            total_gb: this.totalBytes !== null ? +(this.totalBytes / GB).toFixed(2) : null,
            max_gb: +(this.maxBytes / GB).toFixed(1),
            warming: this.warming,
            nas_active: this.nas.active,
            nas_queued: this.nas.pending,
            avg_nas_ms: nasFetches ? Math.round(nasMs / nasFetches) : null,
            ...this.stats,
        };
    }
}

module.exports = new MediaCache();
module.exports.MediaCache = MediaCache;
