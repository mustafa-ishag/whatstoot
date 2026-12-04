import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { useKeys, useLockBody } from '../hooks';
import { useToast } from './Toasts';

export default function SettingsModal({ open, onClose }) {
    const toast = useToast();
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [targetType, setTargetType] = useState('number');
    const [number, setNumber] = useState('');
    const [groupId, setGroupId] = useState('');
    const [groups, setGroups] = useState([]);
    const [groupsLive, setGroupsLive] = useState(false);
    const [groupSearch, setGroupSearch] = useState('');
    const [alertEmail, setAlertEmail] = useState('');
    const [smtpUser, setSmtpUser] = useState('');

    useLockBody(open);
    useKeys(open, { Escape: onClose });

    useEffect(() => {
        if (!open) return undefined;
        const controller = new AbortController();
        setLoading(true);
        setGroupSearch('');

        (async () => {
            try {
                const [settings, groupsData, alertData] = await Promise.allSettled([
                    api('/settings', { signal: controller.signal }),
                    api('/groups', { signal: controller.signal, timeout: 30000 }),
                    api('/alert/settings', { signal: controller.signal }),
                ]);
                const target = settings.value?.settings?.email_whatsapp_target || '';
                if (target.includes('@g.us')) {
                    setTargetType('group');
                    setGroupId(target);
                    setNumber('');
                } else {
                    setTargetType('number');
                    setNumber(target);
                    setGroupId('');
                }
                setGroups(groupsData.value?.groups || []);
                setGroupsLive(!!groupsData.value?.is_live);
                setAlertEmail(alertData.value?.alert_email_to || '');
                setSmtpUser(alertData.value?.smtp_user || '');
                if (settings.status === 'rejected') toast('خطأ في تحميل الإعدادات', 'error');
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        })();

        return () => controller.abort();
    }, [open, toast]);

    const filteredGroups = useMemo(() => {
        const q = groupSearch.toLowerCase().trim();
        if (!q) return groups;
        return groups.filter(g => g.name?.toLowerCase().includes(q) || g.id?.toLowerCase().includes(q));
    }, [groups, groupSearch]);

    const selectedMissing = groupId && !groups.some(g => g.id === groupId);

    const save = async () => {
        const target = targetType === 'number' ? number.trim() : groupId;
        if (!target) {
            toast(targetType === 'number' ? 'الرجاء إدخال رقم الهاتف' : 'الرجاء اختيار مجموعة', 'error');
            return;
        }
        setSaving(true);
        try {
            const data = await api('/settings', { method: 'POST', body: { key: 'email_whatsapp_target', value: target } });
            if (alertEmail.trim()) {
                await api('/alert/settings', { method: 'POST', body: { email: alertEmail.trim() } });
            }
            if (data.success) {
                toast('تم حفظ الإعدادات بنجاح', 'success');
                onClose();
            } else {
                toast(data.message || 'فشل حفظ الإعدادات', 'error');
            }
        } catch (e) {
            toast(e.message, 'error');
        } finally {
            setSaving(false);
        }
    };

    const testAlert = async () => {
        const email = alertEmail.trim();
        if (!email.includes('@')) {
            toast('يرجى كتابة عنوان بريد إلكتروني صحيح أولاً', 'error');
            return;
        }
        setTesting(true);
        try {
            const data = await api('/alert/test', { method: 'POST', body: { email }, timeout: 60000 });
            toast(data.message || (data.success ? 'تم إرسال بريد الاختبار بنجاح!' : 'فشل إرسال بريد الاختبار'), data.success ? 'success' : 'error');
        } catch (e) {
            toast(`خطأ في الإرسال: ${e.message}`, 'error');
        } finally {
            setTesting(false);
        }
    };

    return (
        <div className={`lightbox-overlay${open ? ' active' : ''}`} onClick={onClose}>
            <div className="modal-card" onClick={e => e.stopPropagation()}>
                <button type="button" className="lightbox-close" onClick={onClose} title="إغلاق" style={{ color: 'var(--text-primary)', top: 15, right: 15 }}>
                    &times;
                </button>
                <h2 style={{ marginTop: 0, paddingBottom: 12, marginBottom: 20, fontSize: '1.3rem' }}>⚙️ إعدادات النظام</h2>

                {loading ? (
                    <div className="loading-block" style={{ padding: '30px 0' }}>
                        <div className="spinner-ring" />
                        <p>جاري تحميل الإعدادات...</p>
                    </div>
                ) : (
                    <>
                        <div style={{ marginBottom: 20 }}>
                            <label className="field-label">جهة استقبال رسائل البريد الإلكتروني (مرفقات PDF)</label>
                            <div className="radio-row">
                                <label>
                                    <input type="radio" name="emailTargetType" checked={targetType === 'number'} onChange={() => setTargetType('number')} /> رقم هاتف
                                </label>
                                <label>
                                    <input type="radio" name="emailTargetType" checked={targetType === 'group'} onChange={() => setTargetType('group')} /> مجموعة واتساب
                                </label>
                            </div>

                            {targetType === 'number' ? (
                                <div>
                                    <input type="text" className="modal-input" placeholder="مثال: 966500000000" value={number} onChange={e => setNumber(e.target.value)} />
                                    <small className="field-hint">أدخل الرقم مع رمز الدولة بدون أصفار أو علامة + (مثال: 966...)</small>
                                </div>
                            ) : (
                                <div>
                                    <input
                                        type="text"
                                        className="modal-input"
                                        placeholder="🔍 ابحث عن اسم المجموعة..."
                                        value={groupSearch}
                                        onChange={e => setGroupSearch(e.target.value)}
                                        style={{ marginBottom: 8 }}
                                    />
                                    <select className="modal-input" value={groupId} onChange={e => setGroupId(e.target.value)}>
                                        <option value="">{filteredGroups.length ? '-- اختر مجموعة --' : 'لا توجد مجموعات مطابقة'}</option>
                                        {filteredGroups.map(g => (
                                            <option key={g.id} value={g.id}>
                                                {g.name}
                                                {g.participant_count > 0 ? ` (${g.participant_count} عضو)` : ''}
                                            </option>
                                        ))}
                                        {selectedMissing && groupId.includes('@g.us') && (
                                            <option value={groupId}>المجموعة المحددة حالياً ({groupId.split('@')[0]})</option>
                                        )}
                                    </select>
                                    <small className="field-hint">
                                        {groups.length
                                            ? groupsLive
                                                ? `✅ تم العثور على ${groups.length} مجموعة (مباشرة من واتساب)`
                                                : `💾 تم تحميل ${groups.length} مجموعة مسجلة في النظام`
                                            : 'لم يتم العثور على أي مجموعات'}
                                    </small>
                                </div>
                            )}
                        </div>

                        <div style={{ marginBottom: 20, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
                            <label className="field-label" style={{ marginBottom: 6 }}>🔔 بريد إرسال التنبيهات الإدارية الفورية</label>
                            <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: 10 }}>
                                سيتم إرسال إشعار فوري إلى هذا البريد عند انقطاع واتساب أو طلب مسح رمز QR جديد، أو أخطاء حرجة.
                            </p>
                            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                <input
                                    type="email"
                                    className="modal-input"
                                    placeholder="مثال: name@example.com"
                                    style={{ flex: 1 }}
                                    value={alertEmail}
                                    onChange={e => setAlertEmail(e.target.value)}
                                />
                                <button type="button" className="hdr-btn blue" onClick={testAlert} disabled={testing} style={{ padding: '8px 12px' }}>
                                    {testing ? '⏳ جاري الإرسال...' : '📧 تجربة الإرسال'}
                                </button>
                            </div>
                            {smtpUser && <small className="field-hint">خادم الإرسال: {smtpUser}</small>}
                        </div>
                    </>
                )}

                <div className="modal-actions">
                    <button type="button" className="btn btn-ghost" onClick={onClose}>إلغاء</button>
                    <button type="button" className="btn-primary" onClick={save} disabled={saving || loading}>
                        {saving ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
                    </button>
                </div>
            </div>
        </div>
    );
}
