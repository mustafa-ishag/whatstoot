import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './components/Toasts';
import ErrorBoundary from './components/ErrorBoundary';
import Dashboard from './pages/Dashboard';

// صفحة أوامر العمل تُحمّل عند الحاجة فقط
const WorkOrders = lazy(() => import('./pages/WorkOrders'));

function Loading() {
    return (
        <div className="loading-block">
            <div className="spinner-ring" />
            <p>جاري التحميل...</p>
        </div>
    );
}

export default function App() {
    return (
        <ToastProvider>
            <BrowserRouter>
                <ErrorBoundary>
                    <Suspense fallback={<Loading />}>
                        <Routes>
                            <Route path="/" element={<Dashboard />} />
                            <Route path="/work-orders" element={<WorkOrders />} />
                            <Route path="/work-orders/:wo" element={<WorkOrders />} />
                            {/* روابط الواجهة القديمة */}
                            <Route path="/index.html" element={<Navigate to="/" replace />} />
                            <Route path="/work-orders.html" element={<Navigate to="/work-orders" replace />} />
                            <Route path="*" element={<Navigate to="/" replace />} />
                        </Routes>
                    </Suspense>
                </ErrorBoundary>
            </BrowserRouter>
        </ToastProvider>
    );
}
