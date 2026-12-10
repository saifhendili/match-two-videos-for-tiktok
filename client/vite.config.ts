import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import process from 'node:process';

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, process.cwd(), 'VITE_');
  const backend = process.env.VITE_BACKEND_URL || environment.VITE_BACKEND_URL;
  if (process.env.VERCEL === '1') {
    if (!backend) throw new Error('Set VITE_BACKEND_URL in Vercel to the public HTTPS origin of the Node/FFmpeg backend before deploying.');
    const url = new URL(backend);
    if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password ||
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error('VITE_BACKEND_URL must be a public HTTPS origin without an /api path, credentials, or query parameters.');
    }
  }
  return {
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:5000',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  };
});
