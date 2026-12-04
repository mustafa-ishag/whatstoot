import { useEffect, useState } from 'react';
import { useKeys, useLockBody } from '../hooks';
import PdfViewer from './PdfViewer';

const isVideo = (name) => /\.(mp4|3gp|mov|avi|mkv|webm)$/i.test(name || '');
const isPdf = (name) => /\.pdf$/i.test(name || '');

/** عارض صور/فيديو للوحة التحكم مع التنقل والتدوير والتحميل */
export default function UploadLightbox({ items, index, onIndexChange, onClose }) {
    const open = index !== null && index >= 0 && index < items.length;
    const item = open ? items[index] : null;
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);
    const [rotation, setRotation] = useState(0);
    const [retryKey, setRetryKey] = useState(0);

    useLockBody(open);

    useEffect(() => {
        setLoaded(false);
        setFailed(false);
        setRotation(0);
        setRetryKey(0);
    }, [item?.id]);

    const prev = (e) => {
        e?.stopPropagation();
        if (index > 0) onIndexChange(index - 1);
    };
    const next = (e) => {
        e?.stopPropagation();
        if (index < items.length - 1) onIndexChange(index + 1);
    };

    useKeys(open, { Escape: onClose, ArrowRight: prev, ArrowLeft: next });

    if (!item) return <div className="lightbox-overlay" />;

    const baseSrc = `/api/image-full/${item.id}`;
    const video = isVideo(item.file_name);
    const pdf = isPdf(item.file_name);
    // الصور: نسخة 2048px من كاش السيرفر (أخف بكثير من الأصل)، وعند فشلها نجرب الأصل
    const viewBase = video || pdf || retryKey % 2 === 1 ? baseSrc : `/api/image-thumb/${item.id}?size=large`;
    const src = retryKey ? `${viewBase}${viewBase.includes('?') ? '&' : '?'}r=${retryKey}` : viewBase;

    return (
        <div className="lightbox-overlay active" onClick={onClose}>
            <button type="button" className="lightbox-nav-btn lightbox-prev" onClick={prev} title="السابق">&#10095;</button>
            <button type="button" className="lightbox-nav-btn lightbox-next" onClick={next} title="التالي">&#10094;</button>

            <div className="lightbox-content" onClick={e => e.stopPropagation()}>
                <button type="button" className="lightbox-close" onClick={onClose} title="إغلاق">&times;</button>
                {!loaded && !pdf && (
                    <div className="lightbox-spinner" style={{ display: 'flex' }}>
                        {failed ? (
                            <>
                                <span style={{ color: 'var(--red)' }}>❌ فشل تحميل الملف</span>
                                <button
                                    type="button"
                                    className="lightbox-action-btn"
                                    onClick={() => {
                                        setFailed(false);
                                        setRetryKey(k => k + 1);
                                    }}
                                >
                                    🔄 إعادة المحاولة
                                </button>
                            </>
                        ) : (
                            <>
                                <div className="spinner" />
                                <span>جاري التحميل...</span>
                            </>
                        )}
                    </div>
                )}

                {pdf ? (
                    <div className="dash-pdf-box">
                        <PdfViewer key={baseSrc} src={baseSrc} fileName={item.file_name} />
                    </div>
                ) : video ? (
                    <video
                        key={src}
                        src={src}
                        controls
                        autoPlay
                        onLoadedData={() => setLoaded(true)}
                        onError={() => setFailed(true)}
                        style={{ maxWidth: '90vw', maxHeight: '75vh', borderRadius: 'var(--radius)', opacity: loaded ? 1 : 0, transition: 'opacity 0.4s ease' }}
                    />
                ) : (
                    <img
                        key={src}
                        id="lightboxImage"
                        src={src}
                        alt={item.file_name}
                        onLoad={() => setLoaded(true)}
                        onError={() => {
                            // أول فشل للنسخة الكبيرة => الأصل تلقائياً قبل إظهار رسالة الخطأ
                            if (retryKey === 0) setRetryKey(1);
                            else setFailed(true);
                        }}
                        style={{ opacity: loaded ? 1 : 0, transform: `rotate(${rotation}deg)` }}
                    />
                )}

                <div className="lightbox-info">
                    <span className="lightbox-wo">أمر عمل: {item.work_order}</span>{' '}
                    <span className="lightbox-file">{pdf ? '📄' : video ? '🎬' : '🖼'} {item.file_name}</span>
                </div>
                <div className="lightbox-actions">
                    {!video && !pdf && (
                        <button type="button" className="lightbox-action-btn" onClick={() => setRotation(r => (r + 90) % 360)}>
                            🔄 تدوير
                        </button>
                    )}
                    <a className="lightbox-action-btn" href={baseSrc} download={item.file_name || 'download'} target="_blank" rel="noreferrer">
                        ⬇️ {pdf ? 'فتح / تحميل الملف' : 'تحميل الملف (الأصل)'}
                    </a>
                </div>
            </div>
        </div>
    );
}
