import { formatDuration, formatRelative } from '../utils';

function Item({ status, title, desc, sub }) {
    return (
        <div className="health-item">
            <span className={`health-indicator status-${status}`} />
            <div className="health-info">
                <span className="health-title">{title}</span>
                <span className="health-desc">{desc}</span>
                {sub && <span className="health-sub">{sub}</span>}
            </div>
        </div>
    );
}

export default function HealthBar({ health, onBackup, backupBusy }) {
    const s = health?.services;
    const wa = s?.whatsapp;
    const wd = health?.watchdog;

    let waStatus = 'offline';
    let waText = 'غير متصل';
    if (wa?.ready) {
        waStatus = 'online';
        waText = 'متصل وجاهز';
    } else if (wa?.has_qr) {
        waStatus = 'warning';
        waText = 'مطلوب مسح QR';
    } else if (wa?.state === 'recovering' || wa?.state === 'starting') {
        waStatus = 'warning';
        waText = 'جاري التشغيل/الاسترجاع';
    }
    const waSub = wa?.last_message_at ? `آخر رسالة: ${formatRelative(wa.last_message_at)}` : null;

    let emailStatus = 'offline';
    let emailText = 'معطل';
    if (s?.email_reader?.running) {
        emailStatus = 'online';
        emailText = 'يعمل (IMAP)';
    } else if (s?.email_reader?.enabled) {
        emailStatus = 'warning';
        emailText = 'متوقف / جاري الاتصال';
    }

    const synReady = s?.synology?.ready;

    let serverStatus = 'online';
    let serverText = '—';
    let serverSub = null;
    if (health) {
        const mem = wd?.service_memory_mb ?? health.memory?.rss_mb;
        serverText = `ذاكرة: ${mem} MB | التشغيل: ${formatDuration(health.uptime_seconds)}`;
        if (wd) {
            if (wd.last_check_ok === false) serverStatus = 'warning';
            serverSub = `🛡️ الحارس: ${wd.last_check_ok === false ? 'يعالج مشكلة' : 'يعمل'}${
                wd.recoveries_last_30m ? ` · استرجاعات: ${wd.recoveries_last_30m}` : ''
            }`;
        }
    } else {
        serverStatus = 'offline';
        serverText = 'لا يستجيب';
    }

    return (
        <section className="health-bar">
            <Item status={waStatus} title="واتساب" desc={waText} sub={waSub} />
            <Item status={emailStatus} title="قارئ البريد" desc={emailText} />
            <Item
                status={synReady ? 'online' : 'warning'}
                title={s?.synology?.engine === 'gdrive' ? 'Google Drive' : 'تخزين سينولجي'}
                desc={synReady ? 'متصل' : 'جاري التهيئة...'}
            />
            <Item status={serverStatus} title="موارد السيرفر" desc={serverText} sub={serverSub} />
            <div className="health-item" style={{ justifyContent: 'flex-end' }}>
                <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={onBackup}
                    disabled={backupBusy}
                    title="نسخ احتياطي فوري لقاعدة البيانات"
                    style={{ fontSize: '0.8rem', padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border)', color: 'var(--text-secondary)' }}
                >
                    {backupBusy ? '⏳ جاري النسخ...' : '💾 نسخ احتياطي فوري'}
                </button>
            </div>
        </section>
    );
}
