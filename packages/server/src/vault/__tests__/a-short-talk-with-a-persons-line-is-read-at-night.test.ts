// A conversation that holds a line of a person goes to the Dreamer however short it is, a pasted list in brackets
// included; one with no such line is still skipped when small.
import { describe, it, expect } from 'vitest';
import { classifyTrivial, preprocessMessages } from '../dream-batches.js';
import type { VaultConversation } from '../archive-store.js';

const talk = (...messages: Array<{ role: string; content: string }>): VaultConversation =>
  ({ id: 'c', agentId: 'a', messages: JSON.stringify(messages) }) as VaultConversation;

describe('a short talk at night', () => {
  it('one short sentence of a person and one short answer are read', () => {
    expect(classifyTrivial(talk({ role: 'user', content: 'I moved to Leeds' }, { role: 'assistant', content: 'Noted.' }))).toBeNull();
  });

  it('a pasted list in brackets is the person\'s text', () => {
    expect(preprocessMessages([{ role: 'user', content: '[1, 2, 3]' }]).map((m) => m.content)).toEqual(['[1, 2, 3]']);
  });

  it('a small one with only the agent\'s own words is skipped', () => {
    expect(classifyTrivial(talk({ role: 'assistant', content: 'The nightly backup finished without trouble.' }))).toMatch(/^tiny/);
  });
});
