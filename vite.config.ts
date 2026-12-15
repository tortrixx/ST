import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        // Keep the browser's Host header so the Worker's same-origin CSRF check
        // sees http://localhost:5173 matching the Origin header sent by the SPA.
        changeOrigin: false,
      },
    },
  },
  build: {
    // One stylesheet keeps layout and cascade stable while lazy pages load.
    cssCodeSplit: false,
    outDir: 'dist',
    emptyOutDir: true,
  },
});
