import { useEffect, useRef, useState } from 'react';

function AnimatedNumber({ value }) {
    const [display, setDisplay] = useState(value || 0);
    const fromRef = useRef(value || 0);

    useEffect(() => {
        const target = Number(value) || 0;
        const from = fromRef.current;
        if (from === target) return undefined;
        const start = performance.now();
        const duration = 600;
        let frame;
        const step = (now) => {
            const p = Math.min(1, (now - start) / duration);
            setDisplay(Math.round(from + (target - from) * p));
            if (p < 1) frame = requestAnimationFrame(step);
            else fromRef.current = target;
        };
        frame = requestAnimationFrame(step);
        return () => {
            cancelAnimationFrame(frame);
            fromRef.current = target;
        };
    }, [value]);

    return <span className="stat-value">{display.toLocaleString('ar-SA')}</span>;
}

const ICONS = {
    upload: (
        <>
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
        </>
    ),
    grid: (
        <>
            <rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18" />
            <line x1="7" y1="2" x2="7" y2="22" />
            <line x1="17" y1="2" x2="17" y2="22" />
            <line x1="2" y1="12" x2="22" y2="12" />
        </>
    ),
    folder: <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />,
    clock: (
        <>
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
        </>
    ),
    warn: (
        <>
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
        </>
    ),
    copy: (
        <>
            <rect x="2" y="6" width="16" height="16" rx="2" />
            <path d="M6 2h16v16" />
        </>
    ),
};

const CARDS = [
    { key: 'today_uploads', label: 'رفعات اليوم', color: 'green', icon: 'upload' },
    { key: 'total_uploads', label: 'إجمالي الرفعات', color: 'blue', icon: 'grid' },
    { key: 'unique_wo', label: 'أوامر عمل', color: 'purple', icon: 'folder' },
    { key: 'pending', label: 'في الانتظار', color: 'orange', icon: 'clock' },
    { key: 'unsorted', label: 'غير مصنّف', color: 'yellow', icon: 'warn' },
    { key: 'duplicates', label: 'مكرر (تم تخطيه)', color: 'red', icon: 'copy' },
];

export default function StatsGrid({ stats }) {
    return (
        <section className="stats-grid">
            {CARDS.map(c => (
                <div className="stat-card" key={c.key}>
                    <div className={`stat-icon ${c.color}`}>
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            {ICONS[c.icon]}
                        </svg>
                    </div>
                    <div className="stat-info">
                        <AnimatedNumber value={stats?.[c.key] ?? 0} />
                        <span className="stat-label">{c.label}</span>
                    </div>
                </div>
            ))}
        </section>
    );
}
