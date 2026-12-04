/**
 * عميل API — كل طلب له مهلة حتى لا تتجمد الواجهة أبداً بانتظار رد لا يأتي
 */

const DEFAULT_TIMEOUT_MS = 20000;

export class ApiError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

export async function api(path, { method = 'GET', body, timeout = DEFAULT_TIMEOUT_MS, signal } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), timeout);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort);

    try {
        const res = await fetch(`/api${path}`, {
            method,
            headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: controller.signal,
            cache: 'no-store',
        });

        let data = null;
        try {
            data = await res.json();
        } catch {
            throw new ApiError(`رد غير صالح من الخادم (${res.status})`, res.status);
        }

        if (!res.ok && data?.success !== true) {
            throw new ApiError(data?.message || `خطأ من الخادم (${res.status})`, res.status);
        }
        return data;
    } catch (e) {
        if (e instanceof ApiError) throw e;
        if (controller.signal.aborted && !signal?.aborted) {
            throw new ApiError('انتهت مهلة الاتصال بالخادم', 0);
        }
        if (signal?.aborted) throw e;
        throw new ApiError('تعذر الاتصال بالخادم', 0);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
}

/** تنزيل ملف عبر POST (مثل ZIP للملفات المحددة) */
export async function downloadPost(path, body, fileName, timeout = 10 * 60 * 1000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        const res = await fetch(`/api${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: controller.signal,
        });
        if (!res.ok) throw new ApiError('فشل إنشاء الملف المضغوط', res.status);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    } finally {
        clearTimeout(timer);
    }
}

// روابط الوسائط
// المصغّرات تُولّد على السيرفر: small ≈ 480px للشبكة، large ≈ 2048px للعارض
export const thumbUrl = (file, size = 'small') => {
    const base =
        file.thumb_url ||
        (file.id ? `/api/image-thumb/${file.id}` : `/api/synology/thumb?path=${encodeURIComponent(file.drive_id)}`);
    return `${base}${base.includes('?') ? '&' : '?'}size=${size}`;
};

export const fullUrl = (file) =>
    file.full_url || (file.id ? `/api/image-full/${file.id}` : `/api/synology/full?path=${encodeURIComponent(file.drive_id)}`);

export const downloadUrl = (file) =>
    file.download_url || `/api/synology/download?path=${encodeURIComponent(file.drive_id)}&name=${encodeURIComponent(file.file_name)}`;
