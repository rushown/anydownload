import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // ffmpeg.wasm ships its own worker; Vite must not pre-bundle it.
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'] },
  server: {
    port: 5173,
    // In development, /api goes to the local server.
    proxy: { '/api': { target: process.env.VITE_DEV_API || 'http://localhost:8787', changeOrigin: true } },
  },
  build: { target: 'es2020', chunkSizeWarningLimit: 800 },
});
