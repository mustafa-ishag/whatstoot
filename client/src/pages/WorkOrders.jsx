import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import Header from '../components/Header';
import ErrorBoundary from '../components/ErrorBoundary';
import WorkOrderList from '../components/wo/WorkOrderList';
import WorkOrderDetail from '../components/wo/WorkOrderDetail';
import { useToast } from '../components/Toasts';

export default function WorkOrders() {
    const { wo } = useParams();
    const location = useLocation();
    const navigate = useNavigate();
    const toast = useToast();

    const [orders, setOrders] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [syncing, setSyncing] = useState(false);

    // دعم روابط الواجهة القديمة: work-orders.html#wo=123
    useEffect(() => {
        if (location.hash.startsWith('#wo=')) {
            const old = location.hash.slice(4).trim();
            if (old) navigate(`/work-orders/${encodeURIComponent(old)}`, { replace: true });
        }
    }, [location.hash, navigate]);

    const load = useCallback(async (sync = false) => {
        if (!sync) setLoading(true);
        setError(null);
        try {
            const data = await api(`/work-orders?limit=200${sync ? '&sync=1' : ''}`, { timeout: sync ? 120000 : 60000 });
            setOrders(data.success && Array.isArray(data.work_orders) ? data.work_orders : []);
        } catch (e) {
            setError(e.message);
            if (sync) toast(`فشل التحديث من سينولجي: ${e.message}`, 'error');
        } finally {
            setLoading(false);
        }
    }, [toast]);

    useEffect(() => {
        load(false);
    }, [load]);

    const sync = async () => {
        setSyncing(true);
        await load(true);
        setSyncing(false);
    };

    const actions = [
        { key: 'home', icon: '←', label: 'لوحة التحكم', className: 'plain', to: '/' },
        { key: 'sync', icon: syncing ? '⏳' : '🔄', label: syncing ? 'جاري المزامنة...' : 'تحديث من سينولجي', className: 'blue', onClick: sync, disabled: syncing },
    ];

    return (
        <div className="page-wo">
            <Header title="مستعرض أوامر العمل" subtitle="Synology FileStation & Cloud Storage" actions={actions} />
            <main className="main">
                <ErrorBoundary>
                    {wo ? (
                        <WorkOrderDetail key={wo} workOrder={wo} onListChanged={() => load(true)} />
                    ) : (
                        <WorkOrderList orders={orders} loading={loading} error={error} onRetry={() => load(false)} />
                    )}
                </ErrorBoundary>
            </main>
        </div>
    );
}
