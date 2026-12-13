import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the web app calls /api and Vite forwards it to the API on port 8787.
export default defineConfig({
  plugins: [tailwindcss(), react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react-vendor', test: /node_modules\/(react|react-dom|react-router-dom)/ },
            { name: 'xyflow', test: /node_modules\/@xyflow\/react/ },
            { name: 'prism', test: /node_modules\/prism-react-renderer/ },
            { name: 'motion-ui', test: /node_modules\/(motion|@number-flow|sonner|react-resizable-panels)/ },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: { '/api': { target: process.env.API_URL ?? 'http://127.0.0.1:8787', changeOrigin: true } },
  },
});
