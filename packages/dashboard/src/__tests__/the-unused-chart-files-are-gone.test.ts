import { it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
it.each(['components/CostCharts.tsx'])('%s is gone', (rel) => {
  expect(existsSync(resolve(__dirname, '..', rel))).toBe(false);
});
