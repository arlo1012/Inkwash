import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import stylex from '@stylexjs/unplugin';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

// Only listed host names are accepted (IP addresses and localhost always work).
// Set INKWASH_VITE_ALLOWED_HOSTS="a.example.com,.example.org" to allow more; "*" disables the check.
const allowedHostsEnv = (process.env.INKWASH_VITE_ALLOWED_HOSTS ?? '').trim();
const allowedHosts: true | string[] =
  allowedHostsEnv === '*'
    ? true
    : allowedHostsEnv
      ? allowedHostsEnv
          .split(',')
          .map((h) => h.trim())
          .filter(Boolean)
      : [];

const defaultHost = (process.env.VITE_HOST ?? '').trim() || '127.0.0.1';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    dedupe: ['react', 'react-dom', '@astryxdesign/core'],
  },
  plugins: [
    // Keep Astryx's minified property keys for xstyle merging while isolating
    // generated CSS into our own prefix so unlayered app atoms cannot override
    // Astryx's layered interaction states.
    stylex.vite({ debug: false, classNamePrefix: 'inkwash' }),
    react(),
    // Tailwind only for the assistant-ui (shadcn) components: every class and theme variable is
    // prefixed with `tw`, and no preflight is loaded, so Astryx styles stay untouched.
    tailwindcss(),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/react-router')) {
            return 'react-vendor';
          }
          if (id.includes('node_modules/@astryxdesign/') || id.includes('node_modules/@heroicons/')) {
            return 'ui-vendor';
          }
          if (id.includes('packages/core/')) {
            return 'core-engine';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: defaultHost,
    port: 18390,
    strictPort: true,
    allowedHosts,
    proxy: {
      '/api': {
        target: process.env.GATEWAY_PROXY_TARGET ?? 'http://127.0.0.1:18391',
        changeOrigin: false,
      },
      '/v1': {
        target: process.env.GATEWAY_PROXY_TARGET ?? 'http://127.0.0.1:18391',
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: defaultHost,
    port: 18380,
    strictPort: true,
    allowedHosts,
    proxy: {
      '/api': {
        target: process.env.GATEWAY_PROXY_TARGET ?? 'http://127.0.0.1:18381',
        changeOrigin: false,
      },
      '/v1': {
        target: process.env.GATEWAY_PROXY_TARGET ?? 'http://127.0.0.1:18381',
        changeOrigin: false,
      },
    },
  },
});
