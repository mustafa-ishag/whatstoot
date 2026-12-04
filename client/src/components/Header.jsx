import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTheme, useLockBody } from '../hooks';

/**
 * رأس الصفحة المشترك
 * actions: [{ key, label, icon, className, onClick?, to?, href? }]
 */
export default function Header({ title, subtitle, actions = [], status, onRefresh }) {
    const [theme, toggleTheme] = useTheme();
    const [drawerOpen, setDrawerOpen] = useState(false);
    useLockBody(drawerOpen);

    const renderAction = (a, inDrawer = false) => {
        const content = inDrawer ? (
            <>
                <span>{a.icon}</span>
                <span>{a.drawerLabel || a.label}</span>
            </>
        ) : (
            `${a.icon} ${a.label}`
        );
        const className = inDrawer ? 'drawer-link as-button' : `hdr-btn ${a.className || 'plain'}`;
        const close = () => setDrawerOpen(false);

        if (a.to) {
            return (
                <Link key={a.key} to={a.to} className={className} onClick={close}>
                    {content}
                </Link>
            );
        }
        if (a.href) {
            return (
                <a key={a.key} href={a.href} target="_blank" rel="noreferrer" className={className} onClick={close}>
                    {content}
                </a>
            );
        }
        return (
            <button
                key={a.key}
                type="button"
                className={className}
                disabled={a.disabled}
                onClick={() => {
                    close();
                    a.onClick?.();
                }}
            >
                {content}
            </button>
        );
    };

    return (
        <>
            <header className="header">
                <div className="header-content">
                    <div className="logo">
                        <img src="/logo.png" alt="WhatsToot" className="logo-img" />
                        <div>
                            <h1>{title}</h1>
                            {subtitle && <p className="subtitle">{subtitle}</p>}
                        </div>
                    </div>
                    <div className="header-actions">
                        {actions.map(a => renderAction(a))}
                        {status}
                        <button
                            type="button"
                            className="theme-toggle-btn"
                            onClick={toggleTheme}
                            title={theme === 'dark' ? 'التبديل إلى الوضع النهاري' : 'التبديل إلى الوضع الليلي'}
                        >
                            {theme === 'dark' ? '☀️' : '🌙'}
                        </button>
                        {onRefresh && (
                            <button type="button" className="btn btn-ghost" onClick={onRefresh} title="تحديث يدوي">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                    <polyline points="23 4 23 10 17 10" />
                                    <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
                                </svg>
                            </button>
                        )}
                        <button type="button" className="mobile-menu-btn" onClick={() => setDrawerOpen(o => !o)} title="القائمة">
                            ☰
                        </button>
                    </div>
                </div>
            </header>

            <div className={`drawer-backdrop${drawerOpen ? ' active' : ''}`} onClick={() => setDrawerOpen(false)} />
            <aside className={`mobile-drawer${drawerOpen ? ' active' : ''}`}>
                <div className="drawer-header">
                    <div className="logo">
                        <img src="/logo.png" alt="WhatsToot" className="logo-img" style={{ width: 32, height: 32 }} />
                        <strong style={{ fontSize: '1.1rem', color: 'var(--text-primary)' }}>WhatsToot</strong>
                    </div>
                    <button type="button" className="drawer-close-btn" onClick={() => setDrawerOpen(false)} title="إغلاق">
                        ✕
                    </button>
                </div>
                <nav className="drawer-nav">
                    {actions.map(a => renderAction(a, true))}
                    {onRefresh &&
                        renderAction({ key: 'refresh', icon: '🔄', label: 'تحديث البيانات', onClick: onRefresh }, true)}
                </nav>
            </aside>
        </>
    );
}
