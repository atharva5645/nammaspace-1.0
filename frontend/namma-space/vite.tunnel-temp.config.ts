import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Temporary: a tunnel stack of its own, so the servers another session is using stay untouched.
export default defineConfig({
    plugins: [react()],
    preview: {
        host: '127.0.0.1',
        port: 4176,
        strictPort: true,
        allowedHosts: ['.free.pinggy.net', '.run.pinggy-free.link', '.trycloudflare.com', '.ngrok-free.app'],
        proxy: { '/locate': { target: 'ws://127.0.0.1:8766', ws: true, rewrite: (path) => path.replace(/^\/locate/, '/') } }
    },
    cacheDir: 'node_modules/.vite-phone'
});
