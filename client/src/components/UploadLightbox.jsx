import { useEffect, useState } from 'react';
import { useKeys, useLockBody } from '../hooks';

const isVideo = (name) => /\.(mp4|3gp|mov|avi|mkv|webm)$/i.test(name || '');

/** عارض صور/فيديو للوحة التحكم مع التنقل والتدوير والتحميل */
export default function UploadLightbox({ items, index, onIndexChange, onClose }) {
    const open = index !== null && index >= 0 && index < items.length;
    const item = open ? items[index] : null;
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);
    const [rotation, setRotation] = useState(0);

    useLockBody(open);

    useEffect(() => {
        setLoaded(false);
        setFailed(false);
        setRotation(0);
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

    const src = `/api/image-full/${item.id}`;
    const video = isVideo(item.file_name);

    return (
        <div className="lightbox-overlay active" onClick={onClose}>
            <button type="button" className="lightbox-nav-btn lightbox-prev" onClick={prev} title="السابق">&#10095;</button>
            <button type="button" className="lightbox-nav-btn lightbox-next" onClick={next} title="التالي">&#10094;</button>

            <div className="lightbox-content" onClick={e => e.stopPropagation()}>
                <button type="button" className="lightbox-close" onClick={onClose} title="إغلاق">&times;</button>
                {!loaded && (
                    <div className="lightbox-spinner" style={{ display: 'flex' }}>
                        {failed ? (
                            <span style={{ color: 'var(--red)' }}>❌ فشل تحميل الملف</span>
                        ) : (
                            <>
                                <div className="spinner" />
                                <span>جاري التحميل...</span>
                            </>
                        )}
                    </div>
                )}

                {video ? (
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
                        onError={() => setFailed(true)}
                        style={{ opacity: loaded ? 1 : 0, transform: `rotate(${rotation}deg)` }}
                    />
                )}

                <div className="lightbox-info">
                    <span className="lightbox-wo">أمر عمل: {item.work_order}</span>{' '}
                    <span className="lightbox-file">{video ? '🎬' : '🖼'} {item.file_name}</span>
                </div>
                <div className="lightbox-actions">
                    {!video && (
                        <button type="button" className="lightbox-action-btn" onClick={() => setRotation(r => (r + 90) % 360)}>
                            🔄 تدوير
                        </button>
                    )}
                    <a className="lightbox-action-btn" href={src} download={item.file_name || 'download'} target="_blank" rel="noreferrer">
                        ⬇️ تحميل الصورة
                    </a>
                </div>
            </div>
        </div>
    );
}
