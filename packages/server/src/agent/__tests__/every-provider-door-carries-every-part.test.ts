// One history with a marker word in every place a builder translates: every marker must leave in the
// request each provider door builds, proof that nothing was silently dropped (presence only, the
// goldens pin bytes). The subscription door is checked on the text its real history packer makes.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire, sentBodies, PROVIDER_FORMS, HISTORY } from './fixtures/provider-wire.js';
import { fenceAttachment } from '../../tools/external-content.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

// The real packer the subscription door runs, read once past this file's mock of its module.
const realSdk = vi.importActual<typeof import('../../providers/anthropic-sdk.js')>('../../providers/anthropic-sdk.js');

const fence = fenceAttachment('document', 'MK-HEAD a.png');
const MARKED: typeof HISTORY = [
  { role: 'user', content: 'MK-USER' },
  { role: 'assistant', content: [
    { type: 'text', text: 'MK-ASST' },
    { type: 'tool_use', id: 'call_1', name: 'file_read', input: { arg: 'MK-ARG' } },
    { type: 'tool_use', id: 'call_2', name: 'file_read', input: { arg: '/b.png' } },
  ] },
  { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'call_1', content: 'MK-RES' },
    { type: 'tool_result', tool_use_id: 'call_2', content: [
      { type: 'text', text: 'MK-BLOCK' },
      { type: 'text', text: fence.head },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aW1n' } },
      { type: 'text', text: fence.end },
    ] },
  ] },
  { role: 'assistant', content: 'Done.' },
  { role: 'user', content: 'And now?' },
];

describe('every provider door carries every part of the conversation', () => {
  // The subscription door gets no images, so it loses the image block itself (its packer makes a
  // placeholder); no marker rides the image bytes, the fence rides in the text blocks around it.
  it.each(PROVIDER_FORMS)('%s: the captured request carries every marker of the marked history', async (form) => {
    await callOn(form, false, MARKED, 'MK-SYS You are a helpful agent.');
    let text: string;
    if (form === 'sdk') {
      const { formatHistoryForSystemPrompt } = await realSdk;
      const rec = wire.sdk[0];
      const { historySection, lastUserMessage } = formatHistoryForSystemPrompt(
        rec.messages as Parameters<typeof formatHistoryForSystemPrompt>[0]);
      text = `${rec.systemPrompt}${historySection}${lastUserMessage}`;
    } else text = sentBodies(form).join('\n');
    for (const marker of ['MK-SYS', 'MK-USER', 'MK-ASST', 'MK-ARG', 'MK-RES', 'MK-BLOCK', fence.head, fence.end]) {
      expect(text, `marker ${marker}`).toContain(marker);
    }
  });
});
