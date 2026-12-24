// The mouse tools work once cliclick is installed: its absence is asked about again, not remembered.

import { describe, it, expect, vi } from 'vitest';

const mac = vi.hoisted(() => ({ installed: false }));
vi.mock('../stop-bound-run.js', () => ({
  programOnPath: () => mac.installed,
  runBoundToTheStop: async () => '',
}));
vi.mock('../model.js', () => ({}));
vi.mock('../../services/vision-model.js', () => ({}));

import { mouseMove } from '../system-control.js';

describe('a mouse tool after the advised install', () => {
  it('runs without a restart', async () => {
    expect(await mouseMove('agent-a', { x: 1, y: 2 })).toContain('cliclick is not installed');
    mac.installed = true;
    expect(await mouseMove('agent-a', { x: 1, y: 2 })).toBe('Mouse moved to (1, 2)');
  });
});
