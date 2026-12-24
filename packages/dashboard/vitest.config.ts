// The dashboard's test runner. happy-dom implements the browser APIs this dashboard uses natively
// (jsdom would need each hand-stubbed); `vitest.setup.ts` lists what is still stubbed.

import { defineConfig } from 'vitest/config';

export default defineConfig({
  // `vite.config.ts` is the dev server's config and none of it applies to a test run, so this file
  // stands alone. JSX uses the same `react-jsx` mode `tsconfig.json` declares.
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'happy-dom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // A hang detector, not a speed check: a component test imports a real module graph on a cold cache.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
