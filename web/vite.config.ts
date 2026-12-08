import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Allow forwarded hosts such as GitHub Codespaces (*.app.github.dev).
    allowedHosts: true,
    proxy: { '/api': process.env.API_URL ?? 'http://localhost:4000' },
  },
});
