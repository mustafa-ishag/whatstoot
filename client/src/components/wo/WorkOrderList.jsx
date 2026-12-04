import { memo, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatDate, isEmergencyWO } from '../../utils';
import { useDebounced } from '../../hooks';

const DATE_FILTERS = [
    { key: 'all', label: 'الكل' },
    { key: 'today', label: 'اليوم' },
    { key: 'week', label: 'آخر 7 أيام' },
    { key: 'emergency', label: '🚨 الطوارئ', style: { color: '#ef4444', fontWeight: 700 } },
];

const SOURCE_LABEL = { both: 'سينولجي + قاعدة البيانات', synology: 'سينولجي' };

const WoCard = memo(function WoCard({ wo }) {
    const emergency = isEmergencyWO(wo);
    const [previewOk, setPreviewOk] = useState(true);
    return (
        <Link to={`/work-orders/${encodeURIComponent(wo.work_order)}`} className="wo-card" style={{ textDecoration: 'none', color: 'inherit' }}>
            <div>
                <div className="wo-card-header">
                    <div className="wo-number">
                        <span style={{ color: emergency ? '#ef4444' : 'var(--blue)' }}>{emergency ? '🚨' : '📁'}</span>
                        <span>{wo.work_order}</span>
                        {emergency && <span className="badge-emergency">🚨 طوارئ</span>}
                    </div>
                    <span className="wo-badge">{wo.file_count || 0} ملف</span>
                </div>
                {wo.preview_upload_id && previewOk && (
                    <div className="wo-card-preview">
                        <img src={`/api/image-thumb/${wo.preview_upload_id}?size=small`} alt={wo.work_order} loading="lazy" onError={() => setPreviewOk(false)} />
                    </div>
                )}
                <div className="wo-card-meta">
                    {emergency && (
                        <div className="wo-meta-row">
                            <span>📂 المجلد الأساسي:</span>
                            <strong style={{ color: '#ef4444' }}>مجلد الطوارئ</strong>
                        </div>
                    )}
                    <div className="wo-meta-row">
                        <span>🕒 آخر نشاط:</span>
                        <strong style={{ color: 'var(--text-primary)' }}>{wo.last_activity ? formatDate(wo.last_activity) : 'غير محدد'}</strong>
                    </div>
                    <div className="wo-meta-row">
                        <span>💾 المصدر:</span>
                        <span>{SOURCE_LABEL[wo.source] || 'قاعدة البيانات'}</span>
                    </div>
                </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <span className="btn btn-sm" style={{ background: 'var(--blue-soft)', color: 'var(--blue)', borderRadius: 6, fontWeight: 'bold' }}>فتح المجلد ←</span>
            </div>
        </Link>
    );
});

export default function WorkOrderList({ orders, loading, error, onRetry }) {
    const [dateFilter, setDateFilter] = useState('all');
    const [search, setSearch] = useState('');
    const q = useDebounced(search.trim().toLowerCase(), 200);

    const filtered = useMemo(() => {
        let list = orders;
        const now = Date.now();
        if (dateFilter === 'today') {
            const today = new Date().toISOString().slice(0, 10);
            list = list.filter(wo => wo.last_activity && String(wo.last_activity).startsWith(today));
        } else if (dateFilter === 'week') {
            const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
            list = list.filter(wo => wo.last_activity && new Date(String(wo.last_activity).replace(' ', 'T')).getTime() >= weekAgo);
        } else if (dateFilter === 'emergency') {
            list = list.filter(wo => isEmergencyWO(wo));
        }
        if (q) list = list.filter(wo => String(wo.work_order).toLowerCase().includes(q));
        return list;
    }, [orders, dateFilter, q]);

    return (
        <div>
            <div className="wo-explorer-header">
                <div>
                    <h2 style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--text-primary)', marginBottom: 4 }}>مجلدات أوامر العمل</h2>
                    <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>استعراض كافة المجلدات المخزنة على سينولجي مع سرعة تحميل واستعراض فائقة</p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <div className="date-filter-group">
                        {DATE_FILTERS.map(f => (
                            <button key={f.key} type="button" className={`date-filter-btn${dateFilter === f.key ? ' active' : ''}`} style={f.style} onClick={() => setDateFilter(f.key)}>
                                {f.label}
                            </button>
                        ))}
                    </div>
                    <div className="wo-search-box">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" strokeWidth="2">
                            <circle cx="11" cy="11" r="8" />
                            <line x1="21" y1="21" x2="16.65" y2="16.65" />
                        </svg>
                        <input type="text" placeholder="بحث برقم أمر العمل..." value={search} onChange={e => setSearch(e.target.value)} />
                    </div>
                </div>
            </div>

            {loading ? (
                <div className="loading-block">
                    <div className="spinner-ring" />
                    <p>جاري فحص مجلدات سينولجي وقاعدة البيانات...</p>
                </div>
            ) : error ? (
                <div className="empty-panel">
                    <span className="empty-panel-icon">⚠️</span>
                    <h3>تعذر تحميل أوامر العمل</h3>
                    <p>{error}</p>
                    <button type="button" className="btn-primary" onClick={onRetry}>إعادة المحاولة</button>
                </div>
            ) : filtered.length === 0 ? (
                <div className="empty-panel">
                    <span className="empty-panel-icon">📂</span>
                    <h3>لا توجد مجلدات أوامر عمل</h3>
                    <p>لم يتم العثور على أي أوامر عمل مسجلة أو مطابقة للبحث</p>
                </div>
            ) : (
                <div className="wo-grid">
                    {filtered.map(wo => (
                        <WoCard key={wo.work_order} wo={wo} />
                    ))}
                </div>
            )}
        </div>
    );
}
