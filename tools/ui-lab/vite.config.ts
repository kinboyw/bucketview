import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const root = fileURLToPath(new URL('.', import.meta.url));
const common = fileURLToPath(new URL('../../src/common/', import.meta.url));

export default defineConfig({
  root,
  base: './',
  envDir: root,
  plugins: [vue()],
  resolve: { dedupe: ['vue'] },
  server: { host: '127.0.0.1', port: 14350, strictPort: true, fs: { allow: [root, common] } },
  preview: { host: '127.0.0.1', port: 4351, strictPort: true },
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: true },
});
