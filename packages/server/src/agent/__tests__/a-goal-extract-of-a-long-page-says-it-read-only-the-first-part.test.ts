// A goal extract of a page longer than the reading limit says it read only the first part, as web_fetch does.
import { describe, it, expect, vi } from 'vitest';

vi.mock('playwright', () => ({ chromium: { launch: vi.fn() } }));
vi.mock('../model.js', () => ({ callModel: vi.fn(async () => ({ content: 'Headline: Hello' })) }));
vi.mock('../../router/selector.js', () => ({ selectModel: () => ({ modelId: 'light-model' }) }));
vi.mock('../../config/platform.js', () => ({ isPrimaryAgent: () => true }));
vi.mock('../../services/vision-model.js', () => ({}));
vi.mock('../net-guard.js', () => ({}));
vi.mock('../../db/connection.js', () => ({}));

import { executeWebBrowse, getOrCreateSession } from '../browser.js';

function openPage(text: string): void {
  const page = { evaluate: async () => text, title: async () => 'Example', url: () => 'https://example.com/' };
  Object.assign(getOrCreateSession('agent-a') as unknown as Record<string, unknown>, { page, browser: { isConnected: () => true, close: async () => {} } });
}

describe('a goal extract of a long page', () => {
  it('says it read only the first 50000 characters', async () => {
    openPage('x'.repeat(80_000));
    const out = await executeWebBrowse('agent-a', { action: 'extract', goal: 'the headline' });
    expect(out.startsWith('Extracted (goal: the headline) from the first 50000 of 80000 characters; the rest was not read:')).toBe(true);
  });

  it('a short page says nothing about a cut', async () => {
    openPage('a short page');
    const out = await executeWebBrowse('agent-a', { action: 'extract', goal: 'the headline' });
    expect(out.startsWith('Extracted (goal: the headline):')).toBe(true);
  });
});
