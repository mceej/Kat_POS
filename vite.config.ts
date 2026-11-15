import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Settings starting with VITE_ or V_ are built into the app (V_ is what the Vercel project uses).
  envPrefix: ['VITE_', 'V_'],
  build: { chunkSizeWarningLimit: 1500 },
  test: { include: ['src/**/*.test.ts'] },
} as never);
