// A PDF that cannot be opened is named to the model as not shown, on every provider that reads a PDF as text;
// a contact's file name stays inside its fence.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, bodyOf } from './fixtures/provider-wire.js';
import { fenceAttachment } from '../../tools/external-content.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const damaged: Anthropic.ContentBlockParam = {
  type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from('not a pdf').toString('base64') }, title: 'bill.pdf',
};
const lastText = (): string => String((bodyOf(0).messages as Array<{ content: unknown }>).at(-1)!.content);

describe.each(['compatible', 'ollama'] as const)('a damaged PDF on the %s path', (form) => {
  it('is named as not shown', async () => {
    await callOn(form, false, [{ role: 'user', content: [{ type: 'text', text: 'What do I owe?' }, damaged] }]);
    expect(lastText()).toMatch(/^What do I owe\?\n\n\[Engine note: the attached PDF "bill\.pdf" could not be read \(.+\), so it is NOT shown to you\./);
  });

  it('from a contact is named inside the fence only', async () => {
    const { head, end } = fenceAttachment('text message', 'an attachment from +14045550101');
    await callOn(form, false, [{ role: 'user', content: [{ type: 'text', text: 'What do I owe?' }, { type: 'text', text: head }, damaged, { type: 'text', text: end }] }]);
    expect(lastText()).toContain('NOT shown to you');
    expect(lastText().endsWith(`${head}\nFile name: bill.pdf\n${end}`)).toBe(true);
    expect(lastText().split('bill.pdf')).toHaveLength(2);
  });
});
