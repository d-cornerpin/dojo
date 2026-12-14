// A web_browse goal extract is answered by the light model as a page summary; with no light model the raw page comes back.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { selectModel, callModel } = vi.hoisted(() => ({ selectModel: vi.fn(), callModel: vi.fn() }));

vi.mock('playwright', () => ({ chromium: { launch: vi.fn() } }));
vi.mock('../../model.js', () => ({ callModel }));
vi.mock('../../../router/selector.js', () => ({ selectModel }));
vi.mock('../../../config/platform.js', () => ({ isPrimaryAgent: () => true }));
vi.mock('../../../services/vision-model.js', () => ({}));
vi.mock('../../net-guard.js', () => ({}));
vi.mock('../../../db/connection.js', () => ({}));

import { executeWebBrowse, getOrCreateSession } from '../../browser.js';
import { stripOutsideMarks } from '../../../tools/external-content.js';

function openPage(text: string): void {
  const page = { evaluate: async () => text, title: async () => 'Example', url: () => 'https://example.com/' };
  Object.assign(getOrCreateSession('agent-a') as unknown as Record<string, unknown>, { page, browser: { isConnected: () => true, close: async () => {} } });
}

const extract = async (): Promise<string> => stripOutsideMarks(await executeWebBrowse('agent-a', { action: 'extract', goal: 'the headline' }));

beforeEach(() => {
  selectModel.mockReset();
  selectModel.mockReturnValue({ modelId: 'light-model' });
  callModel.mockReset();
  callModel.mockResolvedValue({ content: 'Headline: Hello' });
  openPage('the page body');
});

describe('a goal extract', () => {
  it('answers with the small model text under the goal header', async () => {
    const out = await extract();
    expect(out).toContain('Extracted (goal: the headline):');
    expect(out).toContain('Headline: Hello');
  });

  it('says the goal was not applied and shows the raw page when no light model exists', async () => {
    selectModel.mockReturnValue(null);
    const out = await extract();
    expect(out.startsWith('(NOTE: your goal was not applied: no light-tier model was available.)')).toBe(true);
    expect(out).toContain('the page body');
  });

  it('asks the model as a page summary', async () => {
    await extract();
    expect(callModel).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'page_summary' }));
  });
});
