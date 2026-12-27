import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const rawBase = process.env.VITE_BASE_PATH || '/'
const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`

const dictProxy = {
  '/api/dict/youdao': {
    target: 'https://dict.youdao.com',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api\/dict\/youdao/, ''),
  },
  '/api/dict/jotoba': {
    target: 'https://jotoba.de',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api\/dict\/jotoba/, ''),
  },
  '/api/dict/jisho': {
    target: 'https://jisho.org',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api\/dict\/jisho/, ''),
  },
  '/api/dict/krdict': {
    target: 'https://krdict.korean.go.kr',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api\/dict\/krdict/, ''),
  },
  '/api/dict/freedict': {
    target: 'https://api.dictionaryapi.dev',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api\/dict\/freedict/, ''),
  },
  '/api/dict/wiktionary': {
    target: 'https://freedictionaryapi.com',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api\/dict\/wiktionary/, ''),
  },
}

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png'],
      manifest: {
        name: 'TriLex · 三语生词本',
        short_name: 'TriLex',
        description: '本地优先的日/英/韩三语生词积累与 FSRS 间隔复习工具',
        theme_color: '#0A0B0E',
        background_color: '#0A0B0E',
        display: 'standalone',
        orientation: 'portrait',
        start_url: base,
        scope: base,
        lang: 'zh-CN',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        cacheId: 'trilex-shell-v11',
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        cleanupOutdatedCaches: true,
        navigateFallbackDenylist: [/^\/api\//],
      },
    }),
  ],
  server: {
    host: true,
    port: 5173,
    proxy: dictProxy,
  },
  preview: {
    host: true,
    proxy: dictProxy,
  },
})
