import { Component } from 'react';

/**
 * أي خطأ في جزء من الواجهة لا يُسقط الصفحة كلها — يظهر بديل مع زر إعادة المحاولة
 */
export default class ErrorBoundary extends Component {
    constructor(props) {
        super(props);
        this.state = { error: null };
    }

    static getDerivedStateFromError(error) {
        return { error };
    }

    componentDidCatch(error, info) {
        console.error('UI error:', error, info?.componentStack);
    }

    render() {
        if (!this.state.error) return this.props.children;
        return (
            <div className="empty-panel" role="alert">
                <span className="empty-panel-icon">⚠️</span>
                <h3>حدث خطأ في عرض هذا الجزء</h3>
                <p>{String(this.state.error?.message || this.state.error)}</p>
                <button className="btn btn-sm btn-primary" onClick={() => this.setState({ error: null })}>
                    إعادة المحاولة
                </button>
            </div>
        );
    }
}
