import path from 'node:path';
import { createRequire } from 'node:module';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const require = createRequire(import.meta.url);
const reactDir = path.dirname(require.resolve('react/package.json'));
const reactDomDir = path.dirname(require.resolve('react-dom/package.json'));

export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@openspeak/core': path.resolve(__dirname, '../packages/core/src'),
      react: reactDir,
      'react-dom': reactDomDir,
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
