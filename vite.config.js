import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('.', import.meta.url));

// The browser app lives in src/client; it also imports the Rule Set engine (src/rules), the bundled Rule Sets
// (src/rulesets), the Map Renderer (src/renderer) and the sample maps in artifacts/.
export default defineConfig({
  root: 'src/client',
  plugins: [react()],
  server: { port: 5173, fs: { allow: [repo] } },
  build: { outDir: '../../dist', emptyOutDir: true },
});
