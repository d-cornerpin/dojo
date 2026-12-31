// The Healer's instructions match its tool policy: it sends nothing to people, it tells the main agent.
import { expect, it, vi } from 'vitest';
import { HEALER, scratchDojo } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
await scratchDojo('healer-soul');
const { getSoulContent } = await import('../assembler.js');

it('the Healer is told that it messages no person and that the main agent decides what they hear', () => {
  const soul = getSoulContent(HEALER);
  expect(soul).toContain('You never message people');
  expect(soul).toContain('tell the main agent with `send_to_agent`: it decides whether to tell them');
  expect(soul).not.toContain('messaging, everything');
});
