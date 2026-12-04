import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Tauri expects a fixed port in dev and serves the built files from dist/ in release.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  build: { target: 'safari16', outDir: 'dist', chunkSizeWarningLimit: 4000 },
  resolve: { conditions: ['source'], dedupe: ['react', 'react-dom'] },
});
