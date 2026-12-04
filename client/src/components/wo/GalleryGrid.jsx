import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { downloadUrl, fullUrl, thumbUrl } from '../../api';
import { formatDate, getFileType } from '../../utils';

export const fileKey = (f) => f.id || f.file_name;

// عدد البطاقات في كل دفعة: المجلدات الكبيرة (آلاف الصور) تُعرض تدريجياً أثناء التمرير
const PAGE = 120;

const BROKEN_IMG =
    "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='100' height='100' viewBox='0 0 24 24' fill='none' stroke='%23666' stroke-width='2'><rect x='3' y='3' width='18' height='18' rx='2'/><circle cx='8.5' cy='8.5' r='1.5'/><path d='M21 15l-5-5L5 21'/></svg>";

function ImageThumb({ file }) {
    const base = thumbUrl(file, 'small');
    const [attempt, setAttempt] = useState(0);
    const [failed, setFailed] = useState(false);
    const [loaded, setLoaded] = useState(false);

    useEffect(() => {
        setAttempt(0);
        setFailed(false);
        setLoaded(false);
    }, [base]);

    // محاولة ثانية واحدة بعد ثانية ونصف (انقطاع عابر في الاتصال بالسينولجي)
    const onError = () => {
        if (attempt < 1) setTimeout(() => setAttempt(a => a + 1), 1500);
        else setFailed(true);
    };

    const src = failed ? BROKEN_IMG : attempt ? `${base}&r=${attempt}` : base;
    return (
        <img
            src={src}
            alt={file.file_name}
            loading="lazy"
            decoding="async"
            className={loaded ? 'is-loaded' : 'is-loading'}
            onLoad={() => setLoaded(true)}
            onError={onError}
        />
    );
}

/**
 * الفيديو: لقطة حقيقية فقط إذا كان الملف مخزّناً على السيرفر (فوري)، وتُحمّل عند ظهور البطاقة فقط.
 * غير المخزّن يعرض أيقونة التشغيل بدل تنزيل الفيديو كاملاً من السينولجي لمجرد عرض لقطة.
 */
function VideoThumb({ file }) {
    const ref = useRef(null);
    const [show, setShow] = useState(false);

    useEffect(() => {
        const el = ref.current;
        if (!file.cached || !el || typeof IntersectionObserver === 'undefined') return undefined;
        const io = new IntersectionObserver(
            (entries) => {
                if (entries.some(e => e.isIntersecting)) {
                    setShow(true);
                    io.disconnect();
                }
            },
            { rootMargin: '200px 0px' }
        );
        io.observe(el);
        return () => io.disconnect();
    }, [file.cached]);

    return (
        <div className="video-thumb-box" ref={ref}>
            {show && <video src={`${fullUrl(file)}#t=0.5`} preload="metadata" muted playsInline />}
            <div className="video-play-overlay">
                <div className="video-play-icon">▶</div>
            </div>
        </div>
    );
}

const GalleryCard = memo(function GalleryCard({ file, index, selected, onToggle, onOpenIndex }) {
    const type = getFileType(file.file_name);
    const ext = (file.file_name || '').split('.').pop().toUpperCase();
    const sender = file.sender ? `من: ${file.sender}` : file.group_name ? `مجموعة: ${file.group_name}` : '';
    const onOpen = () => onOpenIndex(index);

    let thumb;
    let badge;
    if (type === 'image') {
        thumb = <ImageThumb file={file} />;
        badge = <span className="media-type-badge badge-image">🖼 صورة</span>;
    } else if (type === 'video') {
        thumb = <VideoThumb file={file} />;
        badge = <span className="media-type-badge badge-video">🎬 فيديو</span>;
    } else if (type === 'pdf') {
        thumb = (
            <div className="pdf-thumb-box">
                <div className="pdf-icon-large">📄</div>
                <span style={{ fontWeight: 800, fontSize: '0.85rem', color: '#ef4444' }}>مستند PDF</span>
            </div>
        );
        badge = <span className="media-type-badge badge-pdf">📄 PDF</span>;
    } else {
        thumb = (
            <div className="pdf-thumb-box" style={{ background: 'linear-gradient(145deg, #18202f, #141724)' }}>
                <div className="pdf-icon-large" style={{ background: 'rgba(148,163,184,0.15)', borderColor: 'rgba(148,163,184,0.3)', color: '#94a3b8' }}>📁</div>
                <span style={{ fontWeight: 800, fontSize: '0.85rem', color: '#94a3b8' }}>{ext}</span>
            </div>
        );
        badge = <span className="media-type-badge" style={{ background: 'rgba(148,163,184,0.85)', color: '#fff' }}>{ext}</span>;
    }

    return (
        <div className={`gallery-card${selected ? ' selected' : ''}`}>
            <div className="gallery-thumb-wrap" onClick={onOpen}>
                <div
                    className={`gallery-checkbox${selected ? ' checked' : ''}`}
                    onClick={(e) => {
                        e.stopPropagation();
                        onToggle(file);
                    }}
                    title="تحديد الملف"
                />
                {thumb}
                {badge}
            </div>
            <div className="gallery-info">
                <span className="gallery-filename" title={file.file_name}>{file.file_name}</span>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{file.uploaded_at ? formatDate(file.uploaded_at) : ''}</span>
                {sender && <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{sender}</span>}
            </div>
            <div className="gallery-actions">
                <button type="button" className="btn btn-sm btn-ghost" onClick={onOpen} style={{ fontSize: '0.8rem', padding: '4px 8px', color: 'var(--blue)' }}>
                    🔍 استعراض
                </button>
                <a href={downloadUrl(file)} className="btn btn-sm btn-ghost" download={file.file_name} style={{ fontSize: '0.8rem', padding: '4px 8px', color: 'var(--green)', textDecoration: 'none' }}>
                    ⬇️ تحميل
                </a>
            </div>
        </div>
    );
});

export default function GalleryGrid({ files, selected, onToggle, onOpen }) {
    const [limit, setLimit] = useState(PAGE);
    const sentinelRef = useRef(null);

    // قائمة جديدة (مجلد أو فلتر آخر) => نبدأ من الدفعة الأولى؛ إضافة ملفات للقائمة نفسها لا تعيد التمرير
    const firstKey = files.length ? fileKey(files[0]) : null;
    useEffect(() => {
        setLimit(PAGE);
    }, [firstKey]);

    useEffect(() => {
        const el = sentinelRef.current;
        if (!el || limit >= files.length || typeof IntersectionObserver === 'undefined') return undefined;
        const io = new IntersectionObserver(
            (entries) => {
                if (entries.some(e => e.isIntersecting)) setLimit(l => Math.min(l + PAGE, files.length));
            },
            { rootMargin: '1200px 0px' }
        );
        io.observe(el);
        return () => io.disconnect();
    }, [limit, files.length]);

    const openAt = useCallback((index) => onOpen(files, index), [files, onOpen]);
    const visible = files.length > limit ? files.slice(0, limit) : files;

    return (
        <>
            <div className="gallery-grid">
                {visible.map((file, index) => (
                    <GalleryCard
                        key={`${fileKey(file)}-${index}`}
                        file={file}
                        index={index}
                        selected={selected.has(fileKey(file))}
                        onToggle={onToggle}
                        onOpenIndex={openAt}
                    />
                ))}
            </div>
            {limit < files.length && (
                <div ref={sentinelRef} className="gallery-more">
                    <button type="button" className="hdr-btn plain" onClick={() => setLimit(l => Math.min(l + PAGE, files.length))}>
                        عرض المزيد ({files.length - limit} ملف متبقٍ)
                    </button>
                </div>
            )}
        </>
    );
}
