import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const backendTarget = process.env.GPC_API_TARGET || 'http://localhost:3000'

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    allowedHosts: ['.lcl.link', '.lcl.host', '.devtunnels.ms', '.trycloudflare.com'],
    proxy: {
      '/socket.io': {
        target: backendTarget,
        changeOrigin: true,
        ws: true,
      },
      '/api': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/login': {
        target: backendTarget,
        changeOrigin: true,
        bypass: (request) => request.method === 'GET' ? '/index.html' : undefined,
      },
      '/register': {
        target: backendTarget,
        changeOrigin: true,
        bypass: (request) => request.method === 'GET' ? '/index.html' : undefined,
      },
      '/client': {
        target: backendTarget,
        changeOrigin: true,
        bypass: (request) => request.method === 'GET' && request.url.split('?')[0] === '/client'
          ? '/index.html'
          : undefined,
      },
      '/photographer': {
        target: backendTarget,
        changeOrigin: true,
        bypass: (request) => request.method === 'GET' && request.url.split('?')[0] === '/photographer'
          ? '/index.html'
          : undefined,
      },
      '/style.css': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/device': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/save-face': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/remove-face': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/chat-upload': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/upload': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/match-photo': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/unlock-photo': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/book': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/bookings': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/send-message': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/logout': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/profile': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/active-photographers': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/photos': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/messages': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/ai-matches': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/find-expanding': {
        target: backendTarget,
        changeOrigin: true,
      },
      '/uploads': {
        target: backendTarget,
        changeOrigin: true,
      },
    },
  },
})
