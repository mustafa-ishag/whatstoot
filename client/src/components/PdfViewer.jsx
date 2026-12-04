import { useEffect, useRef, useState } from 'react';

// تحميل PDF.js عند الحاجة فقط (لا يزيد حجم الصفحة الرئيسية)
let pdfjsPromise = null;
function loadPdfjs() {
    if (!pdfjsPromise) {
        pdfjsPromise = Promise.all([
            import('pdfjs-dist'),
            import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        ]).then(([pdfjs, worker]) => {
            pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
            return pdfjs;
        }).catch((e) => {
            pdfjsPromise = null;
            throw e;
        });
    }
    return pdfjsPromise;
}

/** صفحة واحدة: تُرسم فقط عند ظهورها في الشاشة لتوفير الذاكرة */
function PdfPage({ pdf, pageNumber, width }) {
    const canvasRef = useRef(null);
    const holderRef = useRef(null);
    const [visible, setVisible] = useState(pageNumber <= 2);
    const [ratio, setRatio] = useState(1.414);

    useEffect(() => {
        const el = holderRef.current;
        if (!el || visible) return undefined;
        const io = new IntersectionObserver((entries) => {
            if (entries.some(e => e.isIntersecting)) {
                setVisible(true);
                io.disconnect();
            }
        }, { rootMargin: '600px 0px' });
        io.observe(el);
        return () => io.disconnect();
    }, [visible]);

    useEffect(() => {
        if (!visible || !pdf || !width) return undefined;
        let task = null;
        let cancelled = false;
        pdf.getPage(pageNumber).then((page) => {
            if (cancelled) return;
            const base = page.getViewport({ scale: 1 });
            setRatio(base.height / base.width);
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const viewport = page.getViewport({ scale: (width / base.width) * dpr });
            const canvas = canvasRef.current;
            if (!canvas) return;
            canvas.width = Math.floor(viewport.width);
            canvas.height = Math.floor(viewport.height);
            task = page.render({ canvasContext: canvas.getContext('2d'), viewport });
            task.promise.catch(() => { });
        }).catch(() => { });
        return () => {
            cancelled = true;
            if (task) task.cancel();
        };
    }, [visible, pdf, pageNumber, width]);

    return (
        <div ref={holderRef} className="pdf-page" style={{ width, height: Math.round(width * ratio) }}>
            {visible && <canvas ref={canvasRef} style={{ width: '100%', height: '100%' }} />}
            <span className="pdf-page-num">{pageNumber}</span>
        </div>
    );
}

/** عارض PDF مدمج يعمل على الجوال والكمبيوتر (PDF.js) مع تكبير/تصغير */
export default function PdfViewer({ src, fileName }) {
    const wrapRef = useRef(null);
    const [pdf, setPdf] = useState(null);
    const [error, setError] = useState('');
    const [progress, setProgress] = useState(0);
    const [zoom, setZoom] = useState(1);
    const [baseWidth, setBaseWidth] = useState(800);
    const [reloadKey, setReloadKey] = useState(0);

    useEffect(() => {
        const el = wrapRef.current;
        if (!el) return undefined;
        const measure = () => setBaseWidth(Math.max(280, Math.min(el.clientWidth - 24, 1000)));
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    useEffect(() => {
        let cancelled = false;
        let loadingTask = null;
        let doc = null;
        setPdf(null);
        setError('');
        setProgress(0);
        setZoom(1);
        loadPdfjs().then((pdfjs) => {
            if (cancelled) return;
            loadingTask = pdfjs.getDocument({
                url: src,
                withCredentials: true,
                // خطوط وجداول ترميز PDF.js (ضرورية لعرض النص العربي بشكل صحيح)
                cMapUrl: '/pdfjs/cmaps/',
                cMapPacked: true,
                standardFontDataUrl: '/pdfjs/standard_fonts/',
            });
            loadingTask.onProgress = ({ loaded, total }) => {
                if (total) setProgress(Math.round((loaded / total) * 100));
            };
            return loadingTask.promise.then((d) => {
                doc = d;
                if (cancelled) d.destroy();
                else setPdf(d);
            });
        }).catch((e) => {
            if (!cancelled) setError(e?.message || 'فشل تحميل الملف');
        });
        return () => {
            cancelled = true;
            if (loadingTask) loadingTask.destroy();
            if (doc) doc.destroy();
        };
    }, [src, reloadKey]);

    const width = Math.round(baseWidth * zoom);

    return (
        <div className="pdf-viewer">
            <div className="pdf-toolbar" onClick={e => e.stopPropagation()}>
                <button type="button" onClick={() => setZoom(z => Math.max(0.5, +(z - 0.25).toFixed(2)))} title="تصغير">➖</button>
                <span>{Math.round(zoom * 100)}%</span>
                <button type="button" onClick={() => setZoom(z => Math.min(3, +(z + 0.25).toFixed(2)))} title="تكبير">➕</button>
                {pdf && <span className="pdf-pages-count">{pdf.numPages} صفحة</span>}
            </div>
            <div ref={wrapRef} className="pdf-scroll">
                {error ? (
                    <div className="media-error">
                        <span>❌ تعذر عرض ملف PDF</span>
                        <small>{error}</small>
                        <div style={{ display: 'flex', gap: 8 }}>
                            <button type="button" className="hdr-btn" onClick={() => setReloadKey(k => k + 1)}>🔄 إعادة المحاولة</button>
                            <a className="hdr-btn blue" href={src} target="_blank" rel="noreferrer">↗ فتح بنافذة جديدة</a>
                        </div>
                    </div>
                ) : !pdf ? (
                    <div className="media-loading">
                        <div className="spinner" />
                        <span>جاري تحميل {fileName || 'الملف'}... {progress ? `${progress}%` : ''}</span>
                    </div>
                ) : (
                    Array.from({ length: pdf.numPages }, (_, i) => (
                        <PdfPage key={`${i}-${width}`} pdf={pdf} pageNumber={i + 1} width={width} />
                    ))
                )}
            </div>
        </div>
    );
}
