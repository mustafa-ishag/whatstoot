import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// أثناء التطوير: npm run dev في مجلد client، والـ API يعمل على 3000
export default defineConfig({
    plugins: [react()],
    base: '/',
    server: {
        port: 5173,
        proxy: {
            '/api': process.env.API_TARGET || 'http://localhost:3000',
        },
    },
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        sourcemap: false,
        chunkSizeWarningLimit: 600,
    },
});
