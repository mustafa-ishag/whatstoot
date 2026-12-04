import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

const ToastContext = createContext(() => {});

export function ToastProvider({ children }) {
    const [toasts, setToasts] = useState([]);
    const idRef = useRef(0);

    const show = useCallback((message, type = 'info') => {
        const id = ++idRef.current;
        setToasts(list => [...list.slice(-4), { id, message, type, exiting: false }]);
        setTimeout(() => {
            setToasts(list => list.map(t => (t.id === id ? { ...t, exiting: true } : t)));
            setTimeout(() => setToasts(list => list.filter(t => t.id !== id)), 300);
        }, 4000);
    }, []);

    const value = useMemo(() => show, [show]);

    return (
        <ToastContext.Provider value={value}>
            {children}
            <div className="toast-container">
                {toasts.map(t => (
                    <div key={t.id} className={`toast ${t.type}${t.exiting ? ' toast-exit' : ''}`}>
                        {t.message}
                    </div>
                ))}
            </div>
        </ToastContext.Provider>
    );
}

export const useToast = () => useContext(ToastContext);
