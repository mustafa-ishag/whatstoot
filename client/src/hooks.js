import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * تنفيذ دالة بشكل دوري:
 * - لا يبدأ طلباً جديداً قبل انتهاء السابق (لا تراكم للطلبات)
 * - يتوقف عندما تكون الصفحة مخفية ويحدّث فور العودة إليها
 */
export function usePolling(fn, intervalMs, { enabled = true } = {}) {
    const fnRef = useRef(fn);
    fnRef.current = fn;

    useEffect(() => {
        if (!enabled) return undefined;
        let stopped = false;
        let timer = null;
        let inFlight = false;

        const run = async () => {
            if (stopped || inFlight) return;
            if (document.visibilityState === 'hidden') return;
            inFlight = true;
            try {
                await fnRef.current();
            } catch {
                // الأخطاء تُعالج داخل الدالة نفسها
            } finally {
                inFlight = false;
            }
        };

        const schedule = () => {
            timer = setTimeout(async () => {
                await run();
                if (!stopped) schedule();
            }, intervalMs);
        };

        const onVisible = () => {
            if (document.visibilityState === 'visible') run();
        };

        run();
        schedule();
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            stopped = true;
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [intervalMs, enabled]);
}

/**
 * اتصال لحظي (SSE) مع إعادة اتصال تلقائية متدرجة إذا انقطع الخادم
 */
export function useEventSource(url, onEvent) {
    const handlerRef = useRef(onEvent);
    handlerRef.current = onEvent;
    const [connected, setConnected] = useState(false);

    useEffect(() => {
        let es = null;
        let retryTimer = null;
        let attempts = 0;
        let closed = false;

        const connect = () => {
            if (closed) return;
            es = new EventSource(url);
            es.onopen = () => {
                attempts = 0;
                setConnected(true);
            };
            es.onmessage = (event) => {
                try {
                    handlerRef.current(JSON.parse(event.data));
                } catch {
                    // تجاهل الرسائل غير الصالحة
                }
            };
            es.onerror = () => {
                setConnected(false);
                es.close();
                attempts++;
                const delay = Math.min(30000, 1000 * 2 ** Math.min(attempts, 5));
                retryTimer = setTimeout(connect, delay);
            };
        };

        connect();
        return () => {
            closed = true;
            clearTimeout(retryTimer);
            es?.close();
        };
    }, [url]);

    return connected;
}

export function useTheme() {
    const [theme, setTheme] = useState(() => {
        try {
            return localStorage.getItem('whatstoot_theme') || 'dark';
        } catch {
            return 'dark';
        }
    });

    useEffect(() => {
        document.documentElement.setAttribute('data-theme', theme);
        try {
            localStorage.setItem('whatstoot_theme', theme);
        } catch {
            // ignore
        }
    }, [theme]);

    const toggle = useCallback(() => setTheme(t => (t === 'dark' ? 'light' : 'dark')), []);
    return [theme, toggle];
}

/** قيمة مؤجلة (للبحث أثناء الكتابة) */
export function useDebounced(value, delay = 300) {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const t = setTimeout(() => setDebounced(value), delay);
        return () => clearTimeout(t);
    }, [value, delay]);
    return debounced;
}

/** اختصارات لوحة المفاتيح عند فتح نافذة */
export function useKeys(active, handlers) {
    const ref = useRef(handlers);
    ref.current = handlers;
    useEffect(() => {
        if (!active) return undefined;
        const onKey = (e) => {
            const h = ref.current[e.key];
            if (h) h(e);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [active]);
}

/** منع تمرير الصفحة خلف النوافذ المنبثقة */
export function useLockBody(active) {
    useEffect(() => {
        if (!active) return undefined;
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = prev;
        };
    }, [active]);
}
