import { useEffect, useState } from 'react';
import { downloadUrl, fullUrl, thumbUrl } from '../../api';
import { getFileType } from '../../utils';
import { useKeys, useLockBody } from '../../hooks';
import PdfViewer from '../PdfViewer';

const BADGES = {
    image: { cls: 'media-type-badge badge-image', label: '🖼 صورة' },
    video: { cls: 'media-type-badge badge-video', label: '🎬 فيديو' },
    pdf: { cls: 'media-type-badge badge-pdf', label: '📄 PDF' },
    other: { cls: 'media-type-badge', label: '📁 ملف' },
};

/** عارض الوسائط السريع: صور (معاينة ثم الأصل)، فيديو، PDF */
export default function MediaLightbox({ files, index, onIndexChange, onClose }) {
    const open = Array.isArray(files) && index !== null && index >= 0 && index < files.length;
    const file = open ? files[index] : null;
    const [rotation, setRotation] = useState(0);
    const [imgSrc, setImgSrc] = useState('');
    const [imgState, setImgState] = useState('loading'); // loading | ok | error
    const [fullFailed, setFullFailed] = useState(false);
    const [thumbFailed, setThumbFailed] = useState(false);
    const [retryKey, setRetryKey] = useState(0);
    const [videoFailed, setVideoFailed] = useState(false);

    useEffect(() => {
        setThumbFailed(false);
        setFullFailed(false);
        setVideoFailed(false);
        setRetryKey(0);
    }, [file]);

    useLockBody(open);

    const count = files?.length || 0;
    const next = (e) => {
        e?.stopPropagation();
        if (count) onIndexChange((index + 1) % count);
    };
    const prev = (e) => {
        e?.stopPropagation();
        if (count) onIndexChange((index - 1 + count) % count);
    };
    useKeys(open, { Escape: onClose, ArrowRight: prev, ArrowLeft: next });

    const type = file ? getFileType(file.file_name) : null;

    // الصور: نعرض المعاينة الكبيرة فوراً ثم نستبدلها بالأصل عند اكتمال تحميله.
    // إذا فشلت المعاينة نكتفي بالأصل، وإذا فشل الاثنان نعرض رسالة مع زر إعادة المحاولة.
    useEffect(() => {
        setRotation(0);
        setImgState('loading');
        if (!file || type !== 'image') {
            setImgSrc('');
            return undefined;
        }
        setImgSrc(thumbUrl(file, 'large'));
        let cancelled = false;
        const full = new Image();
        const fullSrc = fullUrl(file) + (retryKey ? `${fullUrl(file).includes('?') ? '&' : '?'}r=${retryKey}` : '');
        full.onload = () => {
            if (!cancelled) {
                setImgSrc(fullSrc);
                setImgState('ok');
            }
        };
        full.onerror = () => {
            if (!cancelled) setFullFailed(true);
        };
        setFullFailed(false);
        full.src = fullSrc;

        // تحميل مسبق للصور المجاورة
        [index + 1, index - 1].forEach(i => {
            const f = files[(i + count) % count];
            if (f && getFileType(f.file_name) === 'image') {
                const pre = new Image();
                pre.src = thumbUrl(f, 'large');
            }
        });

        return () => {
            cancelled = true;
            full.onload = null;
            full.onerror = null;
            full.src = '';
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [file, type, retryKey]);

    // فشل الأصل + فشل المعاينة = خطأ نهائي
    useEffect(() => {
        if (fullFailed && thumbFailed) setImgState('error');
    }, [fullFailed, thumbFailed]);

    const onImgError = () => {
        if (imgSrc !== thumbUrl(file, 'large')) {
            setImgState('error');
        } else {
            setThumbFailed(true);
            if (fullFailed) setImgState('error');
        }
    };

    const badge = BADGES[type] || BADGES.other;

    return (
        <div className={`fast-lightbox${open ? ' active' : ''}`}>
            {file && (
                <>
                    <div className="lightbox-topbar">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, overflow: 'hidden' }}>
                            <span className={badge.cls} style={{ position: 'static' }}>{badge.label}</span>
                            <span style={{ fontWeight: 700, fontSize: '1rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 350 }}>
                                {file.file_name}
                            </span>
                            <span style={{ opacity: 0.7, fontSize: '0.85rem' }}>({index + 1} من {count})</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            {type === 'image' && (
                                <button type="button" className="hdr-btn" onClick={() => setRotation(r => (r + 90) % 360)} style={{ background: 'rgba(255,255,255,0.1)', color: '#fff' }}>
                                    🔄 تدوير
                                </button>
                            )}
                            {type !== 'image' && (
                                <a href={fullUrl(file)} target="_blank" rel="noreferrer" className="hdr-btn blue">↗ فتح بنافذة جديدة</a>
                            )}
                            <a href={downloadUrl(file)} className="hdr-btn green">⬇️ تحميل</a>
                            <button type="button" className="hdr-btn red" onClick={onClose} title="إغلاق">✕</button>
                        </div>
                    </div>
                    <div
                        className="lightbox-stage"
                        onClick={(e) => {
                            if (e.target === e.currentTarget) onClose();
                        }}
                    >
                        <button type="button" className="lightbox-nav-btn lightbox-prev" onClick={prev} title="السابق (سهم يمين)">&#10095;</button>
                        <div className="lightbox-media-container">
                            {type === 'image' && imgState === 'error' && (
                                <div className="media-error">
                                    <span>❌ تعذر تحميل الصورة</span>
                                    <small>قد يكون الاتصال بالسيرفر بطيئاً أو الملف غير موجود</small>
                                    <div style={{ display: 'flex', gap: 8 }}>
                                        <button
                                            type="button"
                                            className="hdr-btn"
                                            onClick={() => {
                                                setThumbFailed(false);
                                                setRetryKey(k => k + 1);
                                            }}
                                        >
                                            🔄 إعادة المحاولة
                                        </button>
                                        <a className="hdr-btn blue" href={fullUrl(file)} target="_blank" rel="noreferrer">↗ فتح بنافذة جديدة</a>
                                    </div>
                                </div>
                            )}
                            {type === 'image' && imgState !== 'error' && thumbFailed && !fullFailed && imgSrc === thumbUrl(file, 'large') && (
                                <div className="media-loading">
                                    <div className="spinner" />
                                    <span>جاري تحميل الصورة...</span>
                                </div>
                            )}
                            {type === 'image' && imgSrc && imgState !== 'error' && !(thumbFailed && imgSrc === thumbUrl(file, 'large')) && (
                                <img
                                    src={imgSrc}
                                    alt={file.file_name}
                                    onError={onImgError}
                                    style={{
                                        transform: `rotate(${rotation}deg)`,
                                        maxWidth: '95%',
                                        maxHeight: '85vh',
                                        objectFit: 'contain',
                                        borderRadius: 'var(--radius)',
                                        boxShadow: '0 10px 40px rgba(0,0,0,0.6)',
                                    }}
                                />
                            )}
                            {type === 'video' && !videoFailed && (
                                <video key={fullUrl(file)} className="lightbox-video-player" src={fullUrl(file)} controls playsInline autoPlay onError={() => setVideoFailed(true)} style={{ display: 'block' }} />
                            )}
                            {type === 'video' && videoFailed && (
                                <div className="media-error">
                                    <span>❌ تعذر تشغيل الفيديو</span>
                                    <a className="hdr-btn blue" href={fullUrl(file)} target="_blank" rel="noreferrer">↗ فتح بنافذة جديدة</a>
                                </div>
                            )}
                            {type === 'pdf' && (
                                <PdfViewer key={fullUrl(file)} src={fullUrl(file)} fileName={file.file_name} />
                            )}
                            {type === 'other' && (
                                <div className="empty-panel" style={{ background: 'transparent' }}>
                                    <span className="empty-panel-icon">📁</span>
                                    <p>لا يمكن معاينة هذا النوع — استخدم زر التحميل</p>
                                </div>
                            )}
                        </div>
                        <button type="button" className="lightbox-nav-btn lightbox-next" onClick={next} title="التالي (سهم يسار)">&#10094;</button>
                    </div>
                </>
            )}
        </div>
    );
}
