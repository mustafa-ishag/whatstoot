import { useEffect, useState } from 'react';

/**
 * شريط حالة واتساب: متصل / مطلوب QR / غير متصل
 * state: 'connected' | 'qr' | 'offline' | 'unknown'
 */
export default function WaBanner({ state, qrImage, connection, onDisconnect }) {
    const [showConnected, setShowConnected] = useState(false);

    // رسالة "متصل" تظهر 5 ثوانٍ فقط بعد الاتصال
    useEffect(() => {
        if (state !== 'connected') return undefined;
        setShowConnected(true);
        const t = setTimeout(() => setShowConnected(false), 5000);
        return () => clearTimeout(t);
    }, [state]);

    if (state === 'connected') {
        if (!showConnected) return null;
        return (
            <div className="wa-banner">
                <div className="wa-banner-connected" style={{ display: 'flex' }}>
                    <span className="wa-banner-icon">✅</span>
                    <span>واتساب متصل ويعمل بنجاح</span>
                    <button type="button" className="wa-disconnect-btn" onClick={onDisconnect} title="قطع الاتصال">
                        🔌 قطع الاتصال
                    </button>
                </div>
            </div>
        );
    }

    if (state === 'qr') {
        return (
            <div className="wa-banner">
                <div className="wa-banner-qr" style={{ display: 'block' }}>
                    <div className="wa-qr-header">
                        <span className="wa-banner-icon pulse-icon">📱</span>
                        <div>
                            <strong>مطلوب مسح رمز QR</strong>
                            <p>افتح واتساب على جوالك &gt; الأجهزة المرتبطة &gt; ربط جهاز</p>
                        </div>
                    </div>
                    <div className="wa-qr-card">
                        {qrImage ? (
                            <img src={qrImage} alt="QR Code" className="wa-qr-image" />
                        ) : (
                            <div className="wa-qr-image placeholder">⏳ جاري توليد الرمز...</div>
                        )}
                    </div>
                    <div className="wa-qr-footer">
                        <div className="wa-qr-timer">⏳ يتم تحديث الرمز تلقائياً...</div>
                    </div>
                </div>
            </div>
        );
    }

    if (state === 'offline' || state === 'server_down') {
        const recovering = connection?.state === 'recovering' || connection?.state === 'starting';
        return (
            <div className="wa-banner">
                <div className="wa-banner-offline" style={{ display: 'flex' }}>
                    <span className="wa-banner-icon">⚠️</span>
                    <span>
                        {state === 'server_down'
                            ? 'تعذر الاتصال بخادم البوت — جاري إعادة المحاولة...'
                            : recovering
                                ? 'جاري تشغيل واتساب واسترجاع الاتصال تلقائياً...'
                                : 'واتساب غير متصل — جاري إعادة المحاولة...'}
                    </span>
                    <div className="wa-offline-spinner" />
                </div>
            </div>
        );
    }

    return null;
}
