import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import stylex from '@stylexjs/unplugin';

export default defineConfig({
  resolve: {
    dedupe: ['react', 'react-dom', '@astryxdesign/core'],
  },
  plugins: [
    // Keep Astryx's minified property keys for xstyle merging while isolating
    // generated CSS into our own prefix so unlayered app atoms cannot override
    // Astryx's layered interaction states.
    stylex.vite({ debug: false, classNamePrefix: 'deai' }),
    react(),
  ],
  server: {
    host: '0.0.0.0',
    port: 18380,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: process.env.GATEWAY_PROXY_TARGET ?? 'http://127.0.0.1:18381',
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 18380,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: process.env.GATEWAY_PROXY_TARGET ?? 'http://127.0.0.1:18381',
        changeOrigin: false,
      },
    },
  },
});
