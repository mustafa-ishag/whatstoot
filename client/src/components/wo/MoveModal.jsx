import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { useKeys } from '../../hooks';

/** نقل ملفات (المحددة أو الكل) إلى أمر عمل آخر */
export default function MoveModal({ open, mode, workOrder, totalCount, selectedIds, onClose, onMoved, toast }) {
    const [target, setTarget] = useState('');
    const [busy, setBusy] = useState(false);
    const inputRef = useRef(null);
    const isAll = mode === 'all';

    useEffect(() => {
        if (open) {
            setTarget('');
            setTimeout(() => inputRef.current?.focus(), 50);
        }
    }, [open]);

    useKeys(open && !busy, { Escape: onClose });

    const execute = async () => {
        const to = target.trim();
        if (!to) {
            toast('يرجى إدخال رقم أمر العمل الجديد', 'error');
            return;
        }
        if (to === workOrder) {
            toast('رقم أمر العمل الجديد مطابق لرقم أمر العمل الحالي!', 'error');
            return;
        }
        setBusy(true);
        try {
            const data = await api('/work-orders/move', {
                method: 'POST',
                timeout: 10 * 60 * 1000,
                body: { from_wo: workOrder, to_wo: to, all: isAll, file_ids: isAll ? null : Array.from(selectedIds) },
            });
            if (!data.success) throw new Error(data.message || 'فشل النقل');
            toast(data.message || 'تم نقل الملفات بنجاح!', 'success');
            onMoved(isAll, to);
        } catch (e) {
            toast(`خطأ: ${e.message}`, 'error');
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className={`wo-modal${open ? ' active' : ''}`}>
            <div className="wo-modal-content">
                <h3 style={{ color: 'var(--text-primary)', fontSize: '1.25rem', fontWeight: 800, marginBottom: 12 }}>
                    {isAll ? `📦 نقل كل ملفات أمر العمل (${workOrder})` : `📦 نقل الملفات المحددة (${selectedIds.size} ملف)`}
                </h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: 16 }}>
                    {isAll
                        ? `سيتم نقل كافة الملفات (${totalCount} ملف) إلى أمر عمل جديد في سينولجي وقاعدة البيانات.`
                        : `سيتم نقل الملفات المحددة من أمر العمل (${workOrder}) إلى أمر عمل جديد.`}
                </p>
                <div style={{ marginBottom: 16 }}>
                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>
                        رقم أمر العمل الجديد (الهدف):
                    </label>
                    <input
                        ref={inputRef}
                        type="text"
                        inputMode="numeric"
                        placeholder="أدخل رقم أمر العمل الجديد..."
                        value={target}
                        onChange={e => setTarget(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && !busy && execute()}
                        disabled={busy}
                        style={{ width: '100%', padding: '10px 14px', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', color: 'var(--text-primary)', outline: 'none', fontSize: '1rem', fontFamily: 'inherit' }}
                    />
                </div>
                {busy && (
                    <div style={{ marginBottom: 14, textAlign: 'center' }}>
                        <div className="spinner-ring small" />
                        <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>جاري النقل على سينولجي وتحديث البيانات...</p>
                    </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} disabled={busy}>إلغاء</button>
                    <button type="button" className="hdr-btn solid-violet" onClick={execute} disabled={busy}>تأكيد النقل</button>
                </div>
            </div>
        </div>
    );
}
