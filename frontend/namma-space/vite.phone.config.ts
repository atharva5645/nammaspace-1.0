import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * Serves the app to phones on the same Wi-Fi. Phones only allow the camera, motion sensors and AR
 * on https, so this uses a self-signed certificate, which the phone warns about once. The PlayCanvas
 * Inspector of the normal dev server is left out, as its hint covers the controls on a phone.
 */
export default defineConfig({
    plugins: [react(), basicSsl()],
    server: { host: true, port: 5174, strictPort: true },
    // Separate from the normal dev server, so both can run at once
    cacheDir: 'node_modules/.vite-phone'
});
