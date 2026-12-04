import { memo, useState } from 'react';
import { formatRelative } from '../utils';

const STATUS = {
    completed: { label: 'مكتمل', cls: 'badge-completed' },
    pending: { label: 'معلّق', cls: 'badge-pending' },
    waiting: { label: 'بانتظار', cls: 'badge-waiting' },
    duplicate: { label: 'مكرر', cls: 'badge-duplicate' },
    failed: { label: 'فشل', cls: 'badge-failed' },
};

export const FILTERS = [
    { key: 'all', label: 'الكل' },
    { key: 'completed', label: 'مكتمل' },
    { key: 'pending', label: 'معلّق' },
    { key: 'duplicate', label: 'مكرر' },
    { key: 'failed', label: 'فشل' },
];

const isVideo = (name) => /\.(mp4|3gp|mov|avi|mkv|webm)$/i.test(name || '');

function Thumb({ upload, onOpen }) {
    const [broken, setBroken] = useState(false);
    const viewable = upload.status === 'completed' && upload.drive_id;
    if (!viewable) return <span className="thumb-placeholder">—</span>;
    if (isVideo(upload.file_name)) {
        return (
            <div className="thumb-cell thumb-video" onClick={onOpen}>
                <div className="thumb-play">▶</div>
            </div>
        );
    }
    if (broken) return <span className="thumb-placeholder">🖼</span>;
    return (
        <div className="thumb-cell" onClick={onOpen}>
            <img src={`/api/image-thumb/${upload.id}?size=small`} alt="معاينة" loading="lazy" onError={() => setBroken(true)} />
        </div>
    );
}

function UploadsTable({ uploads, loading, onOpen }) {
    return (
        <section className="table-section">
            <div className="table-header">
                <h2>آخر العمليات</h2>
                <span className="table-count">{loading ? '...' : `${uploads.length} نتيجة`}</span>
            </div>
            <div className="table-wrapper">
                <table>
                    <thead>
                        <tr>
                            <th>معاينة</th>
                            <th>أمر العمل</th>
                            <th>اسم الملف</th>
                            <th>المجموعة</th>
                            <th>المرسل</th>
                            <th>الحالة</th>
                            <th>الوقت</th>
                            <th>رابط</th>
                        </tr>
                    </thead>
                    <tbody>
                        {uploads.length === 0 ? (
                            <tr className="empty-row">
                                <td colSpan={8}>
                                    <div className="empty-state">
                                        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                                            <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
                                            <polyline points="13 2 13 9 20 9" />
                                        </svg>
                                        <p>{loading ? 'جاري التحميل...' : 'لا توجد نتائج'}</p>
                                    </div>
                                </td>
                            </tr>
                        ) : (
                            uploads.map((u, index) => {
                                const st = STATUS[u.status] || { label: u.status, cls: '' };
                                return (
                                    <tr key={u.id}>
                                        <td data-label="معاينة">
                                            <Thumb upload={u} onOpen={() => onOpen(index)} />
                                        </td>
                                        <td data-label="أمر العمل">
                                            <span className="wo-number">{u.work_order}</span>
                                        </td>
                                        <td data-label="اسم الملف">
                                            <span className="file-name" title={u.file_name}>{u.file_name}</span>
                                        </td>
                                        <td data-label="المجموعة">
                                            <span className="group-name" title={u.group_name || ''}>{u.group_name || '—'}</span>
                                        </td>
                                        <td data-label="المرسل">{u.sender || '—'}</td>
                                        <td data-label="الحالة">
                                            <span className={`badge ${st.cls}`}>{st.label}</span>
                                        </td>
                                        <td data-label="الوقت" className="time-cell">{formatRelative(u.uploaded_at)}</td>
                                        <td data-label="رابط التخزين">
                                            {u.drive_url ? (
                                                <a href={u.drive_url} target="_blank" rel="noreferrer" className="drive-link">فتح ↗</a>
                                            ) : (
                                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>
        </section>
    );
}

export default memo(UploadsTable);
