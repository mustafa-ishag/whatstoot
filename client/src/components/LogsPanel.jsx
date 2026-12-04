import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';

export default function LogsPanel() {
    const [logs, setLogs] = useState('جاري التحميل...');
    const [busy, setBusy] = useState(false);
    const preRef = useRef(null);

    const load = useCallback(async () => {
        setBusy(true);
        try {
            const data = await api('/logs');
            setLogs(data.success && data.logs ? data.logs : 'لا توجد سجلات');
        } catch (e) {
            setLogs(`خطأ في تحميل السجلات: ${e.message}`);
        } finally {
            setBusy(false);
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    useEffect(() => {
        if (preRef.current) preRef.current.scrollTop = preRef.current.scrollHeight;
    }, [logs]);

    return (
        <section className="logs-section">
            <div className="logs-header">
                <h2>سجل الأحداث</h2>
                <button type="button" className="btn btn-sm btn-ghost" onClick={load} disabled={busy}>
                    {busy ? '...' : 'تحديث'}
                </button>
            </div>
            <pre className="logs-content" ref={preRef}>{logs}</pre>
        </section>
    );
}
