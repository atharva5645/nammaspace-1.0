import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * Serves the app to phones on the same Wi-Fi. Phones only allow the camera, motion sensors and AR
 * on https, so this uses a self-signed certificate, which the phone warns about once. The PlayCanvas
 * Inspector of the normal dev server is left out, as its hint covers the controls on a phone.
 *
 *   npm run dev:phone        the source, rebuilt as you edit it
 *   npm run phone            the built app, which runs at the frame rate the camera needs
 *
 * An https page may not open a plain ws:// socket, so the position finder is passed through this
 * server instead. It also means the finder itself stays bound to this computer.
 */
const locate = { '/locate': { target: 'ws://127.0.0.1:8765', ws: true, rewrite: (path: string) => path.replace(/^\/locate/, '/') } };
/** A tunnel reaches these servers under its own name, which Vite blocks unless the name is listed. */
const tunnels = ['.trycloudflare.com', '.ngrok-free.app', '.loca.lt'];

export default defineConfig({
    plugins: [react(), basicSsl()],
    server: {
        host: true,
        port: 5174,
        strictPort: true,
        allowedHosts: tunnels,
        proxy: locate
    },
    // The built app, for walking the space: no dev-server work between the camera and the screen
    preview: {
        host: true,
        port: 4174,
        strictPort: true,
        allowedHosts: tunnels,
        proxy: locate
    },
    // Separate from the normal dev server, so both can run at once
    cacheDir: 'node_modules/.vite-phone'
});
