import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  // Excalidraw is hoisted to the root node_modules, where another workspace pulls React 18; without dedupe it
  // imports that copy while main.jsx renders with React 19 here, and its hooks crash ("reading 'useEffect'").
  resolve: { dedupe: ['react', 'react-dom'] },
  define: { 'process.env.IS_PREACT': JSON.stringify('false') },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 8000 },
});
