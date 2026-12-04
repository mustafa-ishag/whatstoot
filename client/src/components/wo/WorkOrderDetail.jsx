import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, downloadPost, downloadUrl } from '../../api';
import { folderIsEmail, getFileType, isEmergencyWO } from '../../utils';
import { useToast } from '../Toasts';
import GalleryGrid, { fileKey } from './GalleryGrid';
import MediaLightbox from './MediaLightbox';
import MoveModal from './MoveModal';
import Portal from '../Portal';

const MEDIA_FILTERS = [
    { key: 'all', label: '🌟 الكل' },
    { key: 'image', label: '🖼 الصور' },
    { key: 'video', label: '🎬 الفيديو' },
    { key: 'pdf', label: '📄 مستندات PDF' },
];

const groupOf = (f) => f.group_name || 'عام';

export default function WorkOrderDetail({ workOrder, onListChanged }) {
    const navigate = useNavigate();
    const toast = useToast();
    const emergency = isEmergencyWO(workOrder);

    const [files, setFiles] = useState([]);
    const [groups, setGroups] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [reloadKey, setReloadKey] = useState(0);

    const [viewMode, setViewMode] = useState('folders'); // folders | partitioned
    const [activeGroup, setActiveGroup] = useState(null);
    const [mediaFilter, setMediaFilter] = useState('all');
    const [selected, setSelected] = useState(() => new Set());
    const [lightbox, setLightbox] = useState({ files: null, index: null });
    const [moveMode, setMoveMode] = useState(null); // null | 'all' | 'selected'
    const [nasPending, setNasPending] = useState(false);
    const autoOpenedRef = useRef(false);

    // تحميل ملفات أمر العمل
    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError(null);
        setSelected(new Set());
        setViewMode('folders');
        setMediaFilter('all');
        setNasPending(false);

        api(`/work-orders/${encodeURIComponent(workOrder)}`, { signal: controller.signal, timeout: 60000 })
            .then(data => {
                const list = data.success && Array.isArray(data.files) ? data.files : [];
                const grps = data.groups || [];
                setFiles(list);
                setGroups(grps);
                // مجلد واحد فقط => افتحه مباشرة
                setActiveGroup(grps.length > 1 ? null : grps.length === 1 ? grps[0].name : list.length ? 'عام' : null);
                autoOpenedRef.current = grps.length <= 1;
                setNasPending(!!data.nas_pending);
            })
            .catch(e => {
                if (!controller.signal.aborted) setError(e.message);
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });

        return () => controller.abort();
    }, [workOrder, reloadKey]);

    // ملفات قاعدة البيانات تظهر فوراً؛ ملفات السينولجي الإضافية (البريد/القديمة) تُكمَّل بصمت بعد لحظات
    useEffect(() => {
        if (!nasPending) return undefined;
        const controller = new AbortController();
        api(`/work-orders/${encodeURIComponent(workOrder)}?nas=wait`, { signal: controller.signal, timeout: 60000 })
            .then(data => {
                if (!data.success || !Array.isArray(data.files)) return;
                const grps = data.groups || [];
                setFiles(data.files);
                setGroups(grps);
                // فُتح المجلد الوحيد تلقائياً وظهرت مجلدات أخرى (مثل البريد) => نعرض قائمة المجلدات
                if (autoOpenedRef.current && grps.length > 1) {
                    setActiveGroup(null);
                    autoOpenedRef.current = false;
                }
            })
            .catch(() => { })
            .finally(() => {
                if (!controller.signal.aborted) setNasPending(false);
            });
        return () => controller.abort();
    }, [nasPending, workOrder]);

    const folderFiles = useMemo(() => (activeGroup ? files.filter(f => groupOf(f) === activeGroup) : []), [files, activeGroup]);

    const counts = useMemo(() => {
        const c = { all: folderFiles.length, image: 0, video: 0, pdf: 0 };
        folderFiles.forEach(f => {
            const t = getFileType(f.file_name);
            if (c[t] !== undefined) c[t]++;
        });
        return c;
    }, [folderFiles]);

    const displayed = useMemo(
        () => (mediaFilter === 'all' ? folderFiles : folderFiles.filter(f => getFileType(f.file_name) === mediaFilter)),
        [folderFiles, mediaFilter]
    );

    // ── التحديد ──
    const toggle = useCallback((file) => {
        setSelected(prev => {
            const next = new Set(prev);
            const k = fileKey(file);
            if (next.has(k)) next.delete(k);
            else next.add(k);
            return next;
        });
    }, []);

    const allSelected = displayed.length > 0 && displayed.every(f => selected.has(fileKey(f)));
    const toggleAll = () => setSelected(allSelected ? new Set() : new Set(displayed.map(fileKey)));
    const clearSelection = () => setSelected(new Set());

    const openLightbox = useCallback((list, index) => setLightbox({ files: list, index }), []);

    // ── التنقل ──
    const openGroup = (name) => {
        autoOpenedRef.current = false;
        setActiveGroup(name);
        setViewMode('folders');
        setMediaFilter('all');
        clearSelection();
    };
    const backToFolders = () => {
        clearSelection();
        if (groups.length > 1) {
            setActiveGroup(null);
            setViewMode('folders');
        } else {
            navigate('/work-orders');
        }
    };

    // ── التحميل ──
    const zipUrl = (group) =>
        `/api/work-orders/${encodeURIComponent(workOrder)}/zip${group ? `?group=${encodeURIComponent(group)}` : ''}`;

    const downloadSelected = async () => {
        if (selected.size === 0) return;
        if (selected.size === 1) {
            const k = Array.from(selected)[0];
            const f = files.find(x => fileKey(x) === k);
            if (f) {
                window.location.href = downloadUrl(f);
                return;
            }
        }
        try {
            toast('⏳ جاري تجهيز الملف المضغوط...', 'info');
            await downloadPost(`/work-orders/${encodeURIComponent(workOrder)}/download-selected-zip`, { ids: Array.from(selected) }, `WO_${workOrder}_selected_${Date.now()}.zip`);
        } catch (e) {
            toast(`حدث خطأ أثناء تحميل الملفات: ${e.message}`, 'error');
        }
    };

    const onMoved = (all, to) => {
        setMoveMode(null);
        clearSelection();
        onListChanged?.();
        if (all) navigate(`/work-orders/${encodeURIComponent(to)}`);
        else setReloadKey(k => k + 1);
    };

    const showFoldersGrid = !loading && !error && files.length > 0 && viewMode === 'folders' && !activeGroup;
    const showSingle = !loading && !error && files.length > 0 && viewMode === 'folders' && activeGroup;
    const showPartitioned = !loading && !error && files.length > 0 && viewMode === 'partitioned';
    const activeIsEmail = activeGroup && folderIsEmail(activeGroup);

    return (
        <div className="wo-detail-view" style={{ display: 'block' }}>
            <nav className="wo-breadcrumb">
                <span className="crumb-item" onClick={() => navigate('/work-orders')}>🏠 كافة أوامر العمل</span>
                <span className="crumb-separator">/</span>
                <span className="crumb-item" onClick={backToFolders}>
                    📁 أمر عمل: {workOrder}{' '}
                    {emergency && <span className="badge-emergency" style={{ verticalAlign: 'middle', marginRight: 4 }}>🚨 طوارئ</span>}
                </span>
                {activeGroup && viewMode === 'folders' && (
                    <>
                        <span className="crumb-separator">/</span>
                        <span className="crumb-item active">{activeIsEmail ? '📧' : '📂'} {activeGroup}</span>
                    </>
                )}
            </nav>

            <div className="wo-detail-bar">
                <div>
                    <h2 style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                        <span>📁 أمر عمل:</span>
                        <span style={{ color: emergency ? '#ef4444' : 'var(--blue)' }}>{workOrder}</span>
                        <span className="wo-badge">{loading ? '...' : `${files.length} ملف`}</span>
                        {nasPending && !loading && (
                            <span className="wo-badge" style={{ opacity: 0.75, fontWeight: 600 }} title="جاري إكمال الملفات الإضافية من السينولجي">
                                ⏳ مزامنة…
                            </span>
                        )}
                    </h2>
                    {emergency ? (
                        <p style={{ fontSize: '0.85rem', margin: 0, color: '#ef4444', fontWeight: 700 }}>
                            🚨 معاملة طوارئ (10 أرقام تبدأ بـ 4) — محفوظة في مجلد الطوارئ الرئيسي على السنولوجي
                        </p>
                    ) : (
                        <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', margin: 0 }}>مقسم حسب مجلدات المجموعات والمصادر في السنولوجي</p>
                    )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <div className="view-mode-tabs">
                        <button type="button" className={`view-mode-btn${viewMode === 'folders' ? ' active' : ''}`} onClick={() => setViewMode('folders')}>
                            <span>📂 مجلدات المجموعات</span>
                        </button>
                        <button
                            type="button"
                            className={`view-mode-btn${viewMode === 'partitioned' ? ' active' : ''}`}
                            onClick={() => {
                                setViewMode('partitioned');
                                clearSelection();
                            }}
                        >
                            <span>📑 عرض مقسم للكل</span>
                        </button>
                    </div>
                    <a href={zipUrl()} className="hdr-btn green">📥 تحميل كل أمر العمل (ZIP)</a>
                    <button type="button" className="hdr-btn violet" onClick={() => setMoveMode('all')} disabled={!files.length}>
                        📦 نقل كل الملفات
                    </button>
                </div>
            </div>

            {loading && (
                <div className="loading-block">
                    <div className="spinner-ring" />
                    <p>جاري استعراض مجلدات وملفات أمر العمل...</p>
                </div>
            )}

            {!loading && error && (
                <div className="empty-panel">
                    <span className="empty-panel-icon">⚠️</span>
                    <h3>تعذر استعراض ملفات أمر العمل</h3>
                    <p>{error}</p>
                    <button type="button" className="btn-primary" onClick={() => setReloadKey(k => k + 1)}>إعادة المحاولة</button>
                </div>
            )}

            {!loading && !error && files.length === 0 && (
                <div className="empty-panel">
                    <span className="empty-panel-icon">📷</span>
                    <h3>لا توجد ملفات في هذا المجلد</h3>
                    <p>لم يتم العثور على أي ملفات أو صور مسجلة لأمر العمل هذا</p>
                </div>
            )}

            {showFoldersGrid && (
                <div className="subfolders-container" style={{ display: 'block' }}>
                    <div className="subfolders-header">
                        <div className="subfolders-title">
                            <span>📂 مجلدات المجموعات والمصادر</span>
                            <span className="subfolder-badge" style={{ fontSize: '0.8rem' }}>{groups.length} مجلدات</span>
                        </div>
                        <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>اختر مجلد المجموعة لاستعراض صورها بشكل مستقل:</span>
                    </div>
                    <div className="subfolders-grid">
                        {groups.map(g => {
                            const email = folderIsEmail(g.name, g.type);
                            return (
                                <div key={g.name} className="subfolder-card" onClick={() => openGroup(g.name)}>
                                    <div className={`subfolder-icon${email ? ' email' : ''}`}>{email ? '📧' : '📁'}</div>
                                    <div className="subfolder-info">
                                        <div className="subfolder-name" title={g.name}>{g.name}</div>
                                        <div className="subfolder-meta">
                                            <span className="subfolder-badge">{g.count} ملف</span>
                                            <span>{email ? 'بريد إلكتروني' : 'مجموعة واتساب'}</span>
                                        </div>
                                    </div>
                                    <div className="subfolder-arrow">←</div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {showSingle && (
                <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, background: 'var(--bg-card)', padding: '12px 18px', borderRadius: 'var(--radius)', border: '1px solid var(--border)', flexWrap: 'wrap', gap: 10 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                            <button type="button" className="hdr-btn plain" onClick={backToFolders}>← رجوع لمجلدات أمر العمل</button>
                            <h3 style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--text-primary)', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span>{activeIsEmail ? '📧' : '📂'}</span>
                                <span>مجلد: {activeGroup}</span>
                            </h3>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                            <button type="button" className="hdr-btn plain" onClick={toggleAll}>{allSelected ? '❌ إلغاء تحديد الكل' : '☑️ تحديد الكل'}</button>
                            <a href={zipUrl(activeGroup)} className="hdr-btn green">📥 تحميل هذا المجلد (ZIP)</a>
                        </div>
                    </div>

                    <div className="media-filter-tabs">
                        {MEDIA_FILTERS.map(f => (
                            <button key={f.key} type="button" className={`media-filter-btn${mediaFilter === f.key ? ' active' : ''}`} onClick={() => setMediaFilter(f.key)}>
                                <span>{f.label}</span>
                                <span className="media-filter-count">{counts[f.key]}</span>
                            </button>
                        ))}
                    </div>

                    {displayed.length === 0 ? (
                        <div className="empty-panel">
                            <span className="empty-panel-icon">📷</span>
                            <h3>لا توجد ملفات في هذا التصنيف</h3>
                            <p>لم يتم العثور على أي ملفات مطابقة للفلتر المحدد</p>
                        </div>
                    ) : (
                        <GalleryGrid files={displayed} selected={selected} onToggle={toggle} onOpen={openLightbox} />
                    )}
                </div>
            )}

            {showPartitioned && (
                <div>
                    {groups.length === 0 && <p style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: 40 }}>لا توجد مجلدات مسجلة</p>}
                    {groups.map(g => {
                        const gFiles = files.filter(f => groupOf(f) === g.name);
                        if (!gFiles.length) return null;
                        const email = folderIsEmail(g.name, g.type);
                        return (
                            <div key={g.name} className="folder-section">
                                <div className="folder-section-header">
                                    <div className="folder-section-title">
                                        <span>{email ? '📧' : '📁'}</span>
                                        <span>مجلد: {g.name}</span>
                                        <span className="subfolder-badge">{gFiles.length} ملف</span>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <a href={zipUrl(g.name)} className="hdr-btn green">📥 تحميل مجلد ({g.name}) ZIP</a>
                                        <button type="button" className="hdr-btn blue" onClick={() => openGroup(g.name)}>فتح هذا المجلد بمفرده ←</button>
                                    </div>
                                </div>
                                <GalleryGrid files={gFiles} selected={selected} onToggle={toggle} onOpen={openLightbox} />
                            </div>
                        );
                    })}
                </div>
            )}

            <Portal className="page-wo">
            <div className={`floating-action-bar${selected.size > 0 ? ' active' : ''}`}>
                <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>تم تحديد {selected.size} ملف</span>
                <button type="button" className="hdr-btn solid-green" onClick={downloadSelected}>📥 تحميل المحددة</button>
                <button type="button" className="hdr-btn solid-violet pill" onClick={() => setMoveMode('selected')}>📦 نقل المحددة</button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={clearSelection} style={{ color: 'var(--text-secondary)' }}>إلغاء التحديد</button>
            </div>

            <MoveModal
                open={moveMode !== null}
                mode={moveMode}
                workOrder={workOrder}
                totalCount={files.length}
                selectedIds={selected}
                onClose={() => setMoveMode(null)}
                onMoved={onMoved}
                toast={toast}
            />

            <MediaLightbox
                files={lightbox.files}
                index={lightbox.index}
                onIndexChange={(i) => setLightbox(lb => ({ ...lb, index: i }))}
                onClose={() => setLightbox({ files: null, index: null })}
            />
            </Portal>
        </div>
    );
}
