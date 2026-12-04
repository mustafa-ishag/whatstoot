export function getFileType(fileName) {
    if (!fileName) return 'image';
    const ext = fileName.split('.').pop().toLowerCase();
    if (ext === 'pdf') return 'pdf';
    if (['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', '3gp'].includes(ext)) return 'video';
    if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg'].includes(ext)) return 'image';
    return 'other';
}

export function isEmergencyWO(wo) {
    if (!wo) return false;
    if (typeof wo === 'object') {
        if (wo.is_emergency === true) return true;
        return /^4\d{9}$/.test(String(wo.work_order || ''));
    }
    return /^4\d{9}$/.test(String(wo));
}

function parseDate(dateStr) {
    if (!dateStr) return null;
    const d = new Date(String(dateStr).replace(' ', 'T'));
    return Number.isNaN(d.getTime()) ? null : d;
}

/** وقت نسبي (الآن، 5 دقيقة، 3 ساعة) أو تاريخ */
export function formatRelative(dateStr) {
    const date = parseDate(dateStr);
    if (!date) return dateStr || '—';
    const diffMins = Math.floor((Date.now() - date.getTime()) / 60000);
    if (diffMins < 1) return 'الآن';
    if (diffMins < 60) return `${diffMins} دقيقة`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours} ساعة`;
    return date.toLocaleDateString('ar-SA', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatDate(dateStr) {
    const date = parseDate(dateStr);
    if (!date) return dateStr || '';
    return date.toLocaleDateString('ar-SA', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatDuration(seconds) {
    const s = Math.max(0, Math.floor(seconds || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}ي ${h}س`;
    return `${h}س ${m}د`;
}

export function folderIsEmail(name, type) {
    const n = String(name || '').toLowerCase();
    if (type === 'whatsapp') return false;
    return type === 'email' || n.includes('email') || n.includes('mail');
}
