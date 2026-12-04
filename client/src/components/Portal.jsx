import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * يعرض النوافذ المنبثقة مباشرة داخل body حتى تظهر فوق رأس الصفحة دائماً.
 * className يُطبق على الحاوية (مثل page-wo) لتبقى الأنماط المحصورة فعّالة.
 */
export default function Portal({ children, className }) {
    const [el] = useState(() => {
        const div = document.createElement('div');
        if (className) div.className = className;
        return div;
    });

    useEffect(() => {
        document.body.appendChild(el);
        return () => {
            el.remove();
        };
    }, [el]);

    return createPortal(children, el);
}
