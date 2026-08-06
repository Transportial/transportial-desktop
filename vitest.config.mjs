import path from 'path';
import { defineConfig } from 'vitest/config';

const __dirname = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      // Covers ESM `import … from 'electron'` in the test files themselves.
      // CommonJS `require('electron')` inside the shell modules is handled by
      // the loader patch in test/setup.js — an alias never reaches it.
      electron: path.resolve(__dirname, 'test/mocks/electron.js'),
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
    setupFiles: ['test/setup.js'],
    globals: true,
  },
});
