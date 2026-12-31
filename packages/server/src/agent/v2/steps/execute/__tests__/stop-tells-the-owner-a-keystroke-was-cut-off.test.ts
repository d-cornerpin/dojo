// An act on the Mac's screen that the Stop cut is told to the owner; a look that was cut is not.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ToolCall } from '@dojo/shared';

const broadcasts: Array<Record<string, unknown>> = [];
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: (ev: Record<string, unknown>) => { broadcasts.push(ev); } }));

import { runUnlessStopped } from '../stop-race.js';
import { notifyUserStop } from '../../../../stop-waiters.js';
import { classifyToolResult, type ToolOutcome } from '../../../../tool-outcome.js';

const AGENT = 'e19b-hid-agent';
const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

beforeEach(() => { broadcasts.length = 0; });

async function cutByTheStop(tc: ToolCall): Promise<string | undefined> {
  let settle!: (o: ToolOutcome) => void;
  const work = new Promise<ToolOutcome>((r) => { settle = r; });
  const race = runUnlessStopped(AGENT, tc, () => work);
  notifyUserStop(AGENT);
  const r = await race;
  expect(r.stopped).toBe(true);
  if (r.stopped) expect(r.result.content).toMatch(/may already have happened/);
  // The child the Stop killed ends the handler with an error: the action did not finish.
  settle(classifyToolResult({ toolCallId: tc.id, name: tc.name, content: 'Error: ended by SIGTERM', isError: true }));
  await tick();
  const told = broadcasts.find((b) => b.type === 'chat:error' && b.agentId === AGENT);
  return told === undefined ? undefined : String(told.error);
}

describe('a screen action the Stop cut is told to the owner', () => {
  it.each([
    ['mac_control', { action: 'type', text: 'hello' }],
    ['mac_control', { action: 'click', x: 10, y: 20 }],
    ['mac_control', { action: 'hover', x: 10, y: 20 }],
  ] as const)('%s %o: the owner is told it was cut off and did not finish', async (name, args) => {
    const words = await cutByTheStop({ id: `tc-${name}`, name, arguments: args } as ToolCall);
    expect(words, `the owner heard nothing after ${name} was cut`).toBe(`After you pressed Stop: ${name} was cut off and did not finish.`);
  });

  it('CONTROL: a look at the screen is not an action, so nothing is told', async () => {
    expect(await cutByTheStop({ id: 'tc-shot', name: 'mac_control', arguments: { action: 'display' } } as ToolCall)).toBeUndefined();
  });
});
