import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * Serves the built app to a phone through a tunnel, for when the phone cannot reach this computer
 * directly — a network that keeps its clients apart, or a firewall in the way.
 *
 *   npm run build
 *   npm run tunnel                                     this server, on 4175
 *   ssh -p 443 -R0:localhost:4175 a.pinggy.io          prints the public https address
 *
 * Unlike vite.phone.config.ts there is no certificate here: the tunnel is what the phone talks to,
 * and it supplies https, so this end is plain http on this computer only.
 *
 * A tunnel puts the app, and the position finder behind it, on the open internet for as long as it
 * runs. Use it to test, and stop it afterwards.
 */
export default defineConfig({
    plugins: [react()],
    preview: {
        // Only the tunnel connects, and it runs here
        host: '127.0.0.1',
        port: 4175,
        strictPort: true,
        allowedHosts: ['.serveousercontent.com', '.lhr.life', '.free.pinggy.net', '.run.pinggy-free.link', '.trycloudflare.com', '.ngrok-free.app'],
        // An https page may not open a plain ws:// socket, so the finder is passed through this server
        proxy: { '/locate': { target: 'ws://127.0.0.1:8765', ws: true, rewrite: (path) => path.replace(/^\/locate/, '/') } }
    },
    cacheDir: 'node_modules/.vite-phone'
});
