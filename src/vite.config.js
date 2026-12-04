import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url)); // the repository: src/ plus artifacts/

// Run from src/. The browser app lives in src/client; it also imports the Rule Set engine (src/rules), the bundled Rule Sets
// (src/rulesets), the Map Renderer (src/renderer) and the sample maps in artifacts/.
export default defineConfig({
  root: 'client',
  plugins: [react()],
  server: {
    port: 5173,
    fs: { allow: [repo] },
    // The API server (npm run dev starts it on 3000).
    proxy: { '/api': 'http://localhost:3000', '/ws': { target: 'ws://localhost:3000', ws: true } },
  },
  build: { outDir: '../dist', emptyOutDir: true },
});
