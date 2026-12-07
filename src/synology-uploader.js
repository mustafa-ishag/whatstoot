/**
 * SynologyUploader - رفع الملفات إلى Synology NAS
 * 
 * يستخدم File Station API (REST) للمصادقة وإنشاء المجلدات ورفع الصور
 * بديل لـ src/SynologyUploader.php
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const db = require('./database');

class SynologyUploader {
    constructor(logger) {
        this.logger = logger;
        this.primaryUrl = (config.SYNOLOGY_URL || '').replace(/\/+$/, '');
        this.fallbackUrl = (config.SYNOLOGY_FALLBACK_URL || '').replace(/\/+$/, '');
        this.baseUrl = this.primaryUrl;
        this.fallbackSince = 0;
        this.basePath = config.SYNOLOGY_BASE_PATH || '/photo/work_orders';
        this.sid = null;
        this.initialized = false;
        this.loginAttempts = 0;
        this.MAX_LOGIN_RETRIES = 2;

        // اتصال مباشر (مثل Tailscale) مع تحويل تلقائي للعنوان الاحتياطي (QuickConnect) عند انقطاعه
        if (this.fallbackUrl && this.fallbackUrl !== this.primaryUrl) {
            for (const name of ['apiRequest', 'getThumbnail', 'downloadFile', 'downloadToFile', 'uploadFile']) {
                const orig = this[name].bind(this);
                this[name] = (...args) => this._withFailover(() => orig(...args));
            }
        }
    }

    /** خطأ اتصال حقيقي (الطلب لم يصل للسينولجي) — آمن لإعادة المحاولة عبر عنوان آخر حتى للرفع */
    static isConnectionError(e) {
        const text = `${e && e.message} ${e && e.cause && (e.cause.code || e.cause.message)}`;
        return /fetch failed|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET/i.test(text);
    }

    async _withFailover(fn) {
        // بعد 5 دقائق على الاحتياطي نجرب المباشر من جديد
        if (this.baseUrl === this.fallbackUrl && Date.now() - this.fallbackSince > 5 * 60 * 1000) {
            this.baseUrl = this.primaryUrl;
            this.logger.info(`Synology: retrying direct connection ${this.primaryUrl}`);
        }
        try {
            return await fn();
        } catch (e) {
            if (this.baseUrl !== this.primaryUrl || !SynologyUploader.isConnectionError(e)) throw e;
            this.baseUrl = this.fallbackUrl;
            this.fallbackSince = Date.now();
            this.logger.warning(`Synology direct connection failed (${e.message}) — switching to fallback for 5 minutes`);
            console.warn(`⚠️ تعذر الاتصال المباشر بالسينولجي — التحويل مؤقتاً إلى QuickConnect`);
            return fn();
        }
    }

    /** العنوان المستخدم حالياً (للوحة التحكم) */
    connectionInfo() {
        return {
            mode: this.baseUrl === this.primaryUrl ? 'direct' : 'fallback',
            has_fallback: !!this.fallbackUrl,
        };
    }

    /**
     * تهيئة الاتصال وتسجيل الدخول
     */
    async init() {
        if (this.initialized) return;

        if (!this.baseUrl) {
            throw new Error('Synology URL not configured. Set SYNOLOGY_URL in .env');
        }

        await this.login();
        this.initialized = true;
    }

    /**
     * تسجيل الدخول والحصول على Session ID
     */
    async login() {
        const account = config.SYNOLOGY_USER || '';
        const password = config.SYNOLOGY_PASS || '';

        if (!account || !password) {
            throw new Error('Synology credentials not configured in .env');
        }

        const response = await this.apiRequest('/webapi/entry.cgi', {
            api: 'SYNO.API.Auth',
            version: 7,
            method: 'login',
            account,
            passwd: password,
            session: 'FileStation',
            format: 'sid',
        });

        if (!response.success) {
            const code = response.error?.code || 'unknown';
            throw new Error(`Synology login failed (error code: ${code})`);
        }

        this.sid = response.data.sid;
        this.loginAttempts = 0;
        this.logger.info('Synology FileStation connected');
    }

    /**
     * تسجيل الخروج
     */
    async logout() {
        if (this.sid) {
            try {
                await this.apiRequest('/webapi/entry.cgi', {
                    api: 'SYNO.API.Auth',
                    version: 7,
                    method: 'logout',
                    session: 'FileStation',
                    _sid: this.sid,
                });
            } catch (e) {
                // تجاهل
            }
            this.sid = null;
            this.initialized = false;
        }
    }

    /**
     * إعادة تسجيل الدخول عند انتهاء الجلسة (خطأ 119)
     */
    async reLogin() {
        this.loginAttempts++;
        if (this.loginAttempts > this.MAX_LOGIN_RETRIES) {
            throw new Error('Synology re-login failed: max retries exceeded');
        }
        this.logger.warning(`Synology SID expired, re-authenticating... (attempt ${this.loginAttempts})`);
        this.sid = null;
        this.initialized = false;
        await this.sleep(2000);
        await this.login();
        this.initialized = true;
    }

    /**
     * الحصول على أو إنشاء مجلد لرقم أمر عمل
     * (يدعم أوامر عمل الطوارئ المكونة من 10 أرقام وتبدأ بـ 4 بحفظها في مجلد "الطوارئ")
     * @returns {string} المسار الكامل للمجلد
     */
    async getOrCreateFolder(workOrder, subFolder = null) {
        await this.ensureInitialized();

        // فحص هل أمر العمل يخص الطوارئ (10 أرقام ويبدأ بالرقم 4)
        const isEmergency = /^4\d{9}$/.test(String(workOrder).trim());
        let parentPath = this.basePath;

        if (isEmergency) {
            parentPath = `${this.basePath}/الطوارئ`;
            // التأكد من وجود مجلد "الطوارئ" الأساسي على السنولوجي
            const emergencyFolderReady = db.getFolder('__EMERGENCY_ROOT__');
            if (!emergencyFolderReady) {
                try {
                    await this.createFolder(this.basePath, 'الطوارئ');
                } catch (e) {
                    if (e.message.includes('119')) {
                        await this.reLogin();
                        await this.createFolder(this.basePath, 'الطوارئ');
                    } else if (!e.message.includes('1200')) {
                        this.logger.warning(`Notice creating emergency folder: ${e.message}`);
                    }
                }
                db.saveFolder('__EMERGENCY_ROOT__', parentPath);
                this.logger.info(`Emergency root folder ready: ${parentPath}`);
            }
        }

        const folderPath = parentPath + '/' + workOrder;

        // 1. البحث في قاعدة البيانات أولاً للمجلد الأساسي
        const cachedPath = db.getFolder(workOrder);
        if (!cachedPath) {
            // 2. محاولة إنشاء مجلد أمر العمل داخل المسار المناسب (الطوارئ أو الأساسي)
            try {
                await this.createFolder(parentPath, workOrder);
            } catch (e) {
                if (e.message.includes('119')) {
                    await this.reLogin();
                    await this.createFolder(parentPath, workOrder);
                } else if (!e.message.includes('1200')) {
                    throw e;
                }
            }
            db.saveFolder(workOrder, folderPath);
            this.logger.info(`Folder ready for WO ${workOrder}: ${folderPath}`);
        }

        const effectiveFolderPath = cachedPath || folderPath;

        if (subFolder) {
            const cleanSubFolder = subFolder.replace(/[\\/:*?"<>|]/g, '-').trim() || 'General';
            const subFolderPath = effectiveFolderPath + '/' + cleanSubFolder;
            
            const cachedSub = db.getFolder(workOrder, cleanSubFolder);
            if (cachedSub) return cachedSub;

            try {
                await this.createFolder(effectiveFolderPath, cleanSubFolder);
            } catch (e) {
                if (e.message.includes('119')) {
                    await this.reLogin();
                    await this.createFolder(effectiveFolderPath, cleanSubFolder);
                } else if (!e.message.includes('1200')) {
                    throw e;
                }
            }
            db.saveFolder(workOrder, subFolderPath, cleanSubFolder);
            this.logger.info(`Subfolder ready for WO ${workOrder}/${cleanSubFolder}: ${subFolderPath}`);
            return subFolderPath;
        }

        return effectiveFolderPath;
    }

    /**
     * رفع ملف إلى مجلد محدد
     * @returns {{ id: string, url: string }}
     */
    async upload(localPath, folderPath, fileName) {
        await this.ensureInitialized();

        if (!fs.existsSync(localPath)) {
            throw new Error(`File not found: ${localPath}`);
        }

        let response = await this.uploadFile(localPath, folderPath, fileName);

        if (!response.success) {
            const code = response.error?.code || 'unknown';

            if (code == 119) {
                await this.reLogin();
                response = await this.uploadFile(localPath, folderPath, fileName);
                if (!response.success) {
                    const code2 = response.error?.code || 'unknown';
                    throw new Error(`Synology upload failed after re-login (error code: ${code2})`);
                }
            } else {
                throw new Error(`Synology upload failed (error code: ${code})`);
            }
        }

        const filePath = folderPath + '/' + fileName;
        const url = this.baseUrl + '/d/f/' + encodeURIComponent(filePath);

        const fileSize = fs.statSync(localPath).size;
        this.logger.info(`Uploaded ${fileName} to Synology`, {
            path: filePath,
            folder: folderPath,
            size: fileSize,
        });

        return { id: filePath, url };
    }

    /**
     * نقل ملف من مجلد لآخر على NAS
     */
    async moveFile(sourcePath, destFolder) {
        await this.ensureInitialized();

        let response = await this.apiRequest('/webapi/entry.cgi', {
            api: 'SYNO.FileStation.CopyMove',
            version: 3,
            method: 'start',
            path: JSON.stringify([sourcePath]),
            dest_folder_path: destFolder,
            overwrite: 'false',
            remove_src: 'true',
            _sid: this.sid,
        });

        if (!response.success) {
            const code = response.error?.code || 'unknown';

            if (code == 119) {
                await this.reLogin();
                response = await this.apiRequest('/webapi/entry.cgi', {
                    api: 'SYNO.FileStation.CopyMove',
                    version: 3,
                    method: 'start',
                    path: JSON.stringify([sourcePath]),
                    dest_folder_path: destFolder,
                    overwrite: 'false',
                    remove_src: 'true',
                    _sid: this.sid,
                });
                if (!response.success) {
                    const code2 = response.error?.code || 'unknown';
                    throw new Error(`Failed to move file after re-login (error: ${code2})`);
                }
            } else {
                throw new Error(`Failed to move file (error: ${code})`);
            }
        }

        this.logger.info(`Moved file: ${sourcePath} → ${destFolder}`);
    }

    /**
     * بناء اسم ملف منظّم
     */
    buildFileName(workOrder, extension) {
        const now = new Date();
        const timestamp = require('./utils/time').fileStamp(now); // توقيت الرياض
        const ms = String(now.getMilliseconds()).padStart(3, '0');
        const rand = crypto.randomBytes(2).toString('hex');
        const ext = extension.replace(/^\./, '').toLowerCase();
        return `WO${workOrder}_${timestamp}_${ms}_${rand}.${ext}`;
    }

    /**
     * تحديد امتداد الملف من MIME type
     */
    getExtensionFromMime(mimeType) {
        const map = {
            'image/jpeg': 'jpg',
            'image/png': 'png',
            'image/gif': 'gif',
            'image/webp': 'webp',
            'image/bmp': 'bmp',
            'image/svg+xml': 'svg',
            'image/tiff': 'tiff',
            'video/mp4': 'mp4',
            'video/3gpp': '3gp',
            'application/pdf': 'pdf',
        };
        return map[mimeType] || 'jpg';
    }

    /**
     * اختبار الاتصال
     */
    async testConnection() {
        try {
            await this.ensureInitialized();

            await this.apiRequest('/webapi/entry.cgi', {
                api: 'SYNO.FileStation.List',
                version: 2,
                method: 'list',
                folder_path: path.dirname(this.basePath),
                _sid: this.sid,
            });

            return {
                success: true,
                nas_url: this.baseUrl,
                base_path: this.basePath,
                message: 'Connected to Synology NAS',
            };
        } catch (e) {
            return { success: false, error: e.message };
        }
    }

    // =============================================
    // Private Methods
    // =============================================

    /**
     * إنشاء مجلد جديد
     */
    async createFolder(parentPath, name) {
        const response = await this.apiRequest('/webapi/entry.cgi', {
            api: 'SYNO.FileStation.CreateFolder',
            version: 2,
            method: 'create',
            folder_path: JSON.stringify([parentPath]),
            name: JSON.stringify([name]),
            force_parent: 'true',
            _sid: this.sid,
        });

        if (!response.success) {
            const code = response.error?.code || 'unknown';
            // Code 1200 means folder already exists
            if (code != 1200) {
                throw new Error(`Failed to create folder ${name} in ${parentPath} (error: ${code})`);
            }
        }
    }

    /**
     * رفع ملف عبر multipart/form-data
     */
    async uploadFile(localPath, destPath, fileName) {
        const url = `${this.baseUrl}/webapi/entry.cgi?_sid=${encodeURIComponent(this.sid)}`;

        const form = new FormData(); // Native FormData in Node 18+
        form.append('api', 'SYNO.FileStation.Upload');
        form.append('version', '2');
        form.append('method', 'upload');
        form.append('path', destPath);
        form.append('create_parents', 'true');
        form.append('overwrite', 'false');
        
        const fileBuffer = fs.readFileSync(localPath);
        const blob = new Blob([fileBuffer], { type: this.getMimeType(localPath) });
        form.append('file', blob, fileName);

        // مهلة الرفع تتناسب مع حجم الملف (الرفع عبر QuickConnect بطيء أحياناً):
        // دقيقتان + 25 ثانية لكل ميجابايت، وبحد أقصى 15 دقيقة
        const uploadTimeoutMs = Math.min(15 * 60 * 1000, 120000 + Math.ceil(fileBuffer.length / (1024 * 1024)) * 25000);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), uploadTimeoutMs);

        try {
            const response = await fetch(url, {
                method: 'POST',
                body: form,
                // Do NOT set headers; native fetch automatically sets boundary for FormData
                signal: controller.signal,
            });

            const text = await response.text();
            const data = JSON.parse(text);
            return data;
        } catch (e) {
            if (e.name === 'AbortError') {
                throw new Error(`Synology upload timeout (${Math.round(uploadTimeoutMs / 1000)}s)`);
            }
            throw new Error(`Synology upload error: ${e.message}`);
        } finally {
            clearTimeout(timeout);
        }
    }

    /**
     * طلب API عام (GET)
     */
    async apiRequest(endpoint, params) {
        const queryString = new URLSearchParams(params).toString();
        const url = `${this.baseUrl}${endpoint}?${queryString}`;

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);

        try {
            const response = await fetch(url, {
                signal: controller.signal,
            });

            const text = await response.text();
            const data = JSON.parse(text);
            return data;
        } catch (e) {
            if (e.name === 'AbortError') {
                throw new Error('Synology connection timeout');
            }
            throw new Error(`Synology connection error: ${e.message}`);
        } finally {
            clearTimeout(timeout);
        }
    }

    /**
     * جلب صورة مصغّرة من Synology
     * @param {string} filePath المسار الكامل للملف على NAS
     * @param {'small'|'medium'|'large'} size حجم الصورة المصغّرة
     * @returns {Promise<Buffer>} بيانات الصورة
     */
    async getThumbnail(filePath, size = 'medium') {
        await this.ensureInitialized();

        const params = new URLSearchParams({
            api: 'SYNO.FileStation.Thumb',
            version: '2',
            method: 'get',
            path: filePath,
            size,
            _sid: this.sid,
        });

        const url = `${this.baseUrl}/webapi/entry.cgi?${params.toString()}`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);

        try {
            const response = await fetch(url, { signal: controller.signal });

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const contentType = response.headers.get('content-type') || '';
            // إذا أرجع JSON فهذا يعني خطأ
            if (contentType.includes('application/json')) {
                const data = await response.json();
                if (data.error?.code == 119) {
                    await this.reLogin();
                    return this.getThumbnail(filePath, size);
                }
                throw new Error(`Thumbnail error: ${JSON.stringify(data.error)}`);
            }

            const buffer = Buffer.from(await response.arrayBuffer());
            return buffer;
        } catch (e) {
            if (e.name === 'AbortError') throw new Error('Thumbnail fetch timeout');
            throw e;
        } finally {
            clearTimeout(timeout);
        }
    }

    /**
     * تحميل ملف كامل من Synology
     * @param {string} filePath المسار الكامل للملف على NAS
     * @returns {Promise<{buffer: Buffer, contentType: string}>}
     */
    async downloadFile(filePath) {
        await this.ensureInitialized();

        const params = new URLSearchParams({
            api: 'SYNO.FileStation.Download',
            version: '2',
            method: 'download',
            path: filePath,
            mode: 'download',
            _sid: this.sid,
        });

        const url = `${this.baseUrl}/webapi/entry.cgi?${params.toString()}`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60000);

        try {
            const response = await fetch(url, { signal: controller.signal });

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const contentType = response.headers.get('content-type') || '';
            if (contentType.includes('application/json')) {
                const data = await response.json();
                if (data.error?.code == 119) {
                    await this.reLogin();
                    return this.downloadFile(filePath);
                }
                throw new Error(`Download error: ${JSON.stringify(data.error)}`);
            }

            if (/text\/html/i.test(contentType)) {
                throw new Error('Download error: unexpected HTML response');
            }

            const buffer = Buffer.from(await response.arrayBuffer());
            // Synology يرجع application/octet-stream دائماً في وضع التحميل؛ نحدد النوع من الامتداد
            // حتى يعرض المتصفح PDF والصور والفيديو بدلاً من تنزيلها
            const generic = !contentType || /octet-stream|force-download|binary/i.test(contentType);
            return { buffer, contentType: generic ? this.getMimeType(filePath) : contentType };
        } catch (e) {
            if (e.name === 'AbortError') throw new Error('Download timeout');
            throw e;
        } finally {
            clearTimeout(timeout);
        }
    }

    /**
     * تنزيل ملف من Synology مباشرة إلى القرص (بدون تحميله كاملاً في الذاكرة).
     * مهلة "خمول" بدل مهلة ثابتة: يفشل فقط إذا توقف وصول البيانات (مناسب للفيديو الكبير عبر QuickConnect).
     * @returns {Promise<{bytes: number, contentType: string}>}
     */
    async downloadToFile(filePath, destFile, { idleMs = 30000, maxMs = 15 * 60 * 1000, _retried = false } = {}) {
        await this.ensureInitialized();

        const params = new URLSearchParams({
            api: 'SYNO.FileStation.Download',
            version: '2',
            method: 'download',
            path: filePath,
            mode: 'download',
            _sid: this.sid,
        });

        const url = `${this.baseUrl}/webapi/entry.cgi?${params.toString()}`;
        const controller = new AbortController();
        let idleTimer = null;
        const armIdle = () => {
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => controller.abort(), idleMs);
        };
        const totalTimer = setTimeout(() => controller.abort(), maxMs);
        armIdle();

        try {
            const response = await fetch(url, { signal: controller.signal });
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const contentType = response.headers.get('content-type') || '';
            if (contentType.includes('application/json')) {
                const data = await response.json();
                if (data.error?.code == 119 && !_retried) {
                    clearTimeout(idleTimer);
                    clearTimeout(totalTimer);
                    await this.reLogin();
                    return this.downloadToFile(filePath, destFile, { idleMs, maxMs, _retried: true });
                }
                throw new Error(`Download error: ${JSON.stringify(data.error)}`);
            }
            if (/text\/html/i.test(contentType)) {
                throw new Error('Download error: unexpected HTML response');
            }

            const { Readable, Transform } = require('stream');
            const { pipeline } = require('stream/promises');
            let bytes = 0;
            const meter = new Transform({
                transform(chunk, enc, cb) {
                    bytes += chunk.length;
                    armIdle();
                    cb(null, chunk);
                },
            });
            await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(destFile));

            const expected = parseInt(response.headers.get('content-length') || '', 10);
            if (!bytes) throw new Error('Download error: empty file');
            if (expected > 0 && bytes !== expected) {
                throw new Error(`Download incomplete (${bytes}/${expected} bytes)`);
            }

            const generic = !contentType || /octet-stream|force-download|binary/i.test(contentType);
            return { bytes, contentType: generic ? this.getMimeType(filePath) : contentType };
        } catch (e) {
            if (e.name === 'AbortError' || controller.signal.aborted) throw new Error('Download timeout');
            throw e;
        } finally {
            clearTimeout(idleTimer);
            clearTimeout(totalTimer);
        }
    }

    /**
     * جلب قائمة مجلدات أوامر العمل مباشرة من Synology
     * @returns {Promise<Array<{name: string, path: string, time: number}>>}
     */
    async listWorkOrderFolders() {
        await this.ensureInitialized();

        try {
            const response = await this.apiRequest('/webapi/entry.cgi', {
                api: 'SYNO.FileStation.List',
                version: 2,
                method: 'list',
                folder_path: this.basePath,
                additional: 'time,size',
                _sid: this.sid,
            });

            if (!response.success) {
                if (response.error?.code == 119) {
                    await this.reLogin();
                    return this.listWorkOrderFolders();
                }
                throw new Error(`Failed to list folders on Synology (error code: ${response.error?.code})`);
            }

            const items = response.data?.files || [];
            const result = [];

            for (const item of items) {
                if (!item.isdir) continue;

                if (item.name === 'الطوارئ') {
                    // فحص المجلدات الفرعية داخل مجلد "الطوارئ"
                    try {
                        const emergencyRes = await this.apiRequest('/webapi/entry.cgi', {
                            api: 'SYNO.FileStation.List',
                            version: 2,
                            method: 'list',
                            folder_path: item.path,
                            additional: 'time,size',
                            _sid: this.sid,
                        });
                        if (emergencyRes.success && emergencyRes.data?.files) {
                            for (const emItem of emergencyRes.data.files) {
                                if (emItem.isdir) {
                                    result.push({
                                        name: emItem.name,
                                        path: emItem.path,
                                        time: emItem.additional?.time?.mtime || 0,
                                        is_emergency: true,
                                    });
                                }
                            }
                        }
                    } catch (emErr) {
                        this.logger.warning(`Failed to list folders inside الطوارئ: ${emErr.message}`);
                    }
                } else {
                    result.push({
                        name: item.name,
                        path: item.path,
                        time: item.additional?.time?.mtime || 0,
                        is_emergency: /^4\d{9}$/.test(item.name),
                    });
                }
            }

            return result;
        } catch (e) {
            this.logger.warning(`Failed to list work order folders: ${e.message}`);
            return [];
        }
    }

    /**
     * جلب قائمة الملفات داخل مجلد أمر عمل (يدعم المجلدات الفرعية)
     * @param {string} folderPath المسار الكامل للمجلد (أو رقم أمر العمل)
     * @returns {Promise<Array<{name: string, path: string, isdir: boolean, size: number, time: number}>>}
     */
    async listFiles(folderPath, { strict = false } = {}) {
        await this.ensureInitialized();

        // إذا تم تمرير رقم أمر العمل فقط وليس مساراً كاملاً
        if (!folderPath.startsWith('/')) {
            const isEmergency = /^4\d{9}$/.test(String(folderPath).trim());
            const parent = isEmergency ? `${this.basePath}/الطوارئ` : this.basePath;
            folderPath = `${parent}/${folderPath}`;
        }

        try {
            const response = await this.apiRequest('/webapi/entry.cgi', {
                api: 'SYNO.FileStation.List',
                version: 2,
                method: 'list',
                folder_path: folderPath,
                additional: 'size,time,real_path',
                _sid: this.sid,
            });

            if (!response.success) {
                if (response.error?.code == 119) {
                    await this.reLogin();
                    return this.listFiles(folderPath, { strict });
                }
                // 408 = المجلد غير موجود (أمر عمل بلا مجلد على NAS) — قائمة فارغة وليست خطأ
                if (response.error?.code == 408) return [];
                throw new Error(`Failed to list files on Synology (error code: ${response.error?.code})`);
            }

            const items = response.data?.files || [];
            const result = [];
            const subDirs = [];

            for (const item of items) {
                if (item.isdir) {
                    subDirs.push(item.path);
                } else {
                    result.push({
                        name: item.name,
                        path: item.path,
                        isdir: false,
                        size: item.additional?.size || 0,
                        time: item.additional?.time?.mtime || 0,
                    });
                }
            }

            // المجلدات الفرعية (اسم القروب / المرسل / email) بالتوازي — 4 في نفس الوقت بدل واحد تلو الآخر
            for (let i = 0; i < subDirs.length; i += 4) {
                const batch = await Promise.all(
                    subDirs.slice(i, i + 4).map(dir => this.listFiles(dir).catch(() => []))
                );
                for (const subFiles of batch) result.push(...subFiles);
            }

            return result;
        } catch (e) {
            if (strict) throw e;
            this.logger.warning(`Failed to list files for folder ${folderPath}: ${e.message}`);
            return [];
        }
    }

    /**
     * التأكد من تهيئة الاتصال
     */
    async ensureInitialized() {
        if (!this.initialized) {
            await this.init();
        }
    }

    getMimeType(filePath) {
        const ext = path.extname(filePath).toLowerCase();
        const types = {
            '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
            '.png': 'image/png', '.gif': 'image/gif',
            '.webp': 'image/webp', '.bmp': 'image/bmp',
            '.svg': 'image/svg+xml', '.tiff': 'image/tiff',
            '.heic': 'image/heic', '.heif': 'image/heif',
            '.mp4': 'video/mp4', '.3gp': 'video/3gpp', '.mov': 'video/quicktime',
            '.webm': 'video/webm', '.mkv': 'video/x-matroska',
            '.pdf': 'application/pdf',
        };
        return types[ext] || 'application/octet-stream';
    }

    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

module.exports = SynologyUploader;
