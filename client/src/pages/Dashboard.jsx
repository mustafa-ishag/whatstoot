import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useDebounced, useEventSource, usePolling } from '../hooks';
import Header from '../components/Header';
import WaBanner from '../components/WaBanner';
import HealthBar from '../components/HealthBar';
import StatsGrid from '../components/StatsGrid';
import UploadsTable, { FILTERS } from '../components/UploadsTable';
import LogsPanel from '../components/LogsPanel';
import SettingsModal from '../components/SettingsModal';
import UploadLightbox from '../components/UploadLightbox';
import ErrorBoundary from '../components/ErrorBoundary';
import { useToast } from '../components/Toasts';

export default function Dashboard() {
    const toast = useToast();

    const [stats, setStats] = useState(null);
    const [uploads, setUploads] = useState([]);
    const [uploadsLoading, setUploadsLoading] = useState(true);
    const [health, setHealth] = useState(null);
    const [bot, setBot] = useState(null);
    const [serverDown, setServerDown] = useState(false);
    const [qrImage, setQrImage] = useState(null);

    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState('all');
    const debouncedSearch = useDebounced(search, 400);

    const [settingsOpen, setSettingsOpen] = useState(false);
    const [lightboxIndex, setLightboxIndex] = useState(null);
    const [backupBusy, setBackupBusy] = useState(false);

    const prevWaState = useRef(null);
    const uploadsReq = useRef(0);

    // ── تحميل البيانات ──
    const loadStats = useCallback(async () => {
        try {
            const data = await api('/stats');
            if (data.success) setStats(data.stats);
        } catch {
            // الحالة العامة تُعرض من loadStatus
        }
    }, []);

    const loadUploads = useCallback(async () => {
        const reqId = ++uploadsReq.current;
        const params = new URLSearchParams({ limit: '50' });
        if (debouncedSearch) params.set('wo', debouncedSearch);
        if (filter !== 'all') params.set('status', filter);
        try {
            const data = await api(`/uploads?${params}`);
            if (reqId !== uploadsReq.current) return; // رد قديم تم تجاوزه
            if (data.success) setUploads(data.uploads || []);
        } catch {
            // تجاهل — سيُعاد المحاولة في الدورة التالية
        } finally {
            if (reqId === uploadsReq.current) setUploadsLoading(false);
        }
    }, [debouncedSearch, filter]);

    const loadStatus = useCallback(async () => {
        try {
            const [b, h] = await Promise.all([api('/bot-status', { timeout: 10000 }), api('/health', { timeout: 10000 })]);
            setBot(b);
            setHealth(h);
            setServerDown(false);

            if (!b.whatsapp_ready && b.has_qr) {
                const qr = await api('/qr', { timeout: 10000 }).catch(() => null);
                if (qr?.success && qr.qr) setQrImage(qr.qr);
            } else {
                setQrImage(null);
            }
        } catch {
            setServerDown(true);
        }
    }, []);

    const refreshAll = useCallback(() => {
        loadStats();
        loadUploads();
        loadStatus();
    }, [loadStats, loadUploads, loadStatus]);

    // حالة واتساب للعرض
    const waState = serverDown ? 'server_down' : !bot ? 'unknown' : bot.whatsapp_ready ? 'connected' : bot.has_qr ? 'qr' : 'offline';

    useEffect(() => {
        const prev = prevWaState.current;
        if (prev && prev !== 'connected' && prev !== 'unknown' && waState === 'connected') {
            toast('✅ تم الاتصال بواتساب بنجاح!', 'success');
        }
        prevWaState.current = waState;
    }, [waState, toast]);

    // التحديث الدوري: أسرع عندما يكون واتساب غير متصل
    const fast = waState !== 'connected' && waState !== 'unknown';
    usePolling(loadStatus, fast ? 3000 : 15000);
    usePolling(loadStats, 30000);
    usePolling(loadUploads, 30000);

    // إعادة تحميل الجدول فور تغيير البحث أو الفلتر
    useEffect(() => {
        setUploadsLoading(true);
        loadUploads();
    }, [loadUploads]);

    // التحديثات اللحظية
    useEventSource('/api/events', (payload) => {
        if (payload.type === 'upload') {
            loadStats();
            loadUploads();
            const d = payload.data || {};
            const word = d.action === 'uploaded' ? 'تم رفع' : 'في الانتظار';
            toast(`📸 ${word}: ${d.file_name || ''} لأمر ${d.work_order || 'غير مصنف'}`, 'success');
        } else if (payload.type === 'bot_status' || payload.type === 'qr') {
            loadStatus();
        }
    });

    // ── الإجراءات ──
    const disconnect = async () => {
        if (!window.confirm('هل أنت متأكد من قطع اتصال واتساب؟\nسيتم إنشاء QR Code جديد لإعادة الربط.')) return;
        try {
            const data = await api('/disconnect', { method: 'POST' });
            toast(data.success ? '🔌 تم قطع الاتصال — سيظهر رمز QR خلال لحظات' : data.message || 'فشل قطع الاتصال', data.success ? 'success' : 'error');
            setTimeout(loadStatus, 3000);
        } catch (e) {
            toast(e.message, 'error');
        }
    };

    const backup = async () => {
        setBackupBusy(true);
        try {
            const data = await api('/backup/create', { method: 'POST', timeout: 120000 });
            toast(data.message || (data.success ? 'تم إنشاء النسخة الاحتياطية بنجاح!' : 'فشل إنشاء النسخة الاحتياطية'), data.success ? 'success' : 'error');
        } catch (e) {
            toast(`خطأ: ${e.message}`, 'error');
        } finally {
            setBackupBusy(false);
        }
    };

    const exportCsv = () => {
        const params = new URLSearchParams();
        if (search) params.set('wo', search);
        if (filter !== 'all') params.set('status', filter);
        window.location.href = `/api/export-csv?${params}`;
    };

    const statusBadge = (
        <div className="bot-status">
            <span className={`status-dot ${waState === 'connected' ? 'online' : 'offline'}`} />
            <span className="status-text">
                {waState === 'connected' ? 'متصل' : waState === 'qr' ? 'بانتظار QR' : waState === 'unknown' ? '...' : 'غير متصل'}
            </span>
        </div>
    );

    const actions = [
        { key: 'csv', icon: '📊', label: 'تصدير Excel', drawerLabel: 'تصدير بيانات Excel', className: 'green', onClick: exportCsv },
        { key: 'wo', icon: '📁', label: 'أوامر العمل', drawerLabel: 'مستعرض أوامر العمل', className: 'purple', to: '/work-orders' },
        { key: 'settings', icon: '⚙️', label: 'الإعدادات', drawerLabel: 'إعدادات النظام', className: 'blue', onClick: () => setSettingsOpen(true) },
        { key: 'relink', icon: '🔌', label: 'إعادة ربط', drawerLabel: 'إعادة ربط الواتساب', className: 'red', onClick: disconnect },
        { key: 'storage', icon: '🔍', label: 'فحص التخزين', drawerLabel: 'فحص الاتصال بالتخزين', className: 'teal', href: '/api/test-storage' },
    ];

    return (
        <>
            {serverDown && <div className="offline-strip">⚠️ الخادم لا يستجيب حالياً — سيتم إعادة الاتصال تلقائياً</div>}
            <Header title="WhatsToot" subtitle="بوت تنظيم صور أوامر العمل" actions={actions} status={statusBadge} onRefresh={refreshAll} />

            <WaBanner state={waState} qrImage={qrImage} connection={bot?.connection} onDisconnect={disconnect} />

            <main className="main">
                <ErrorBoundary>
                    <HealthBar health={serverDown ? null : health} onBackup={backup} backupBusy={backupBusy} />
                </ErrorBoundary>

                <ErrorBoundary>
                    <StatsGrid stats={stats} />
                </ErrorBoundary>

                <section className="search-section">
                    <div className="search-box">
                        <svg className="search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <circle cx="11" cy="11" r="8" />
                            <line x1="21" y1="21" x2="16.65" y2="16.65" />
                        </svg>
                        <input type="text" placeholder="بحث برقم أمر العمل..." autoComplete="off" value={search} onChange={e => setSearch(e.target.value)} />
                    </div>
                    <div className="filter-tabs">
                        {FILTERS.map(f => (
                            <button key={f.key} type="button" className={`tab${filter === f.key ? ' active' : ''}`} onClick={() => setFilter(f.key)}>
                                {f.label}
                            </button>
                        ))}
                    </div>
                </section>

                <ErrorBoundary>
                    <UploadsTable uploads={uploads} loading={uploadsLoading} onOpen={setLightboxIndex} />
                </ErrorBoundary>

                <ErrorBoundary>
                    <LogsPanel />
                </ErrorBoundary>
            </main>

            <UploadLightbox items={uploads} index={lightboxIndex} onIndexChange={setLightboxIndex} onClose={() => setLightboxIndex(null)} />
            <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
        </>
    );
}
