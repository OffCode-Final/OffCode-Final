import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// https://vite.dev/config/
export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:1234',
        changeOrigin: true
      }
    }
  },
  resolve: {
    dedupe: ['yjs', 'y-protocols', 'y-websocket', 'y-indexeddb']
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'icons.svg', 'pyodide/**/*', 'logos/**/*'],
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm,data,zip}'],
        maximumFileSizeToCacheInBytes: 50 * 1024 * 1024, // 50MB limit to precache Pyodide wasm & data files
        cleanupOutdatedCaches: true,
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/health/, /^\/rooms/, /^\/api/],
        runtimeCaching: [
          {
            // Cache proxied extension icons & screenshots for offline use
            urlPattern: ({ url }) =>
              url.pathname.startsWith('/api/extensions/icon') || url.pathname.startsWith('/api/extensions/image'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'offcode-extension-media',
              expiration: {
                maxEntries: 250,
                maxAgeSeconds: 60 * 60 * 24 * 14
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          },
          {
            // Never cache health checks, rooms or remaining API routes
            urlPattern: /^\/(health|rooms|api)(\/.*)?$/,
            handler: 'NetworkOnly'
          }
        ]
      },
      manifest: {
        name: 'OffCode - Offline Multiplayer Code Editor',
        short_name: 'OffCode',
        description: 'Collaborative code editor that works offline with CRDT sync',
        theme_color: '#0f172a',
        background_color: '#0f172a',
        display: 'standalone',
        icons: [
          {
            src: 'favicon.svg',
            sizes: '192x192',
            type: 'image/svg+xml'
          }
        ]
      }
    })
  ]
});
