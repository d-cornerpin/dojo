import { describe, it, expect } from 'vitest';
import { turnEnds } from '../lib/turn-ends';

// A chat row shaped like what the turn walk needs (a ChatMessage fits).
interface Row {
  id: string;
  role: string;
  content: string;
  displayKind?: string | null;
  conversationId?: string | null;
  source?: string | null;
  origin?: unknown;
}

const userRow = (id: string, content = 'a request'): Row =>
  ({ id, role: 'user', content, conversationId: 'c1' });

const toolRow = (
  id: string,
  calls: Array<{ id: string; name: string; input?: Record<string, unknown> }>,
  conversationId: string | null = 'c1',
): Row => ({
  id,
  role: 'assistant',
  content: JSON.stringify(calls.map((c) => ({ type: 'tool_use', ...c }))),
  conversationId,
});

const textRow = (id: string, content: string, extra: Partial<Row> = {}): Row =>
  ({ id, role: 'assistant', content, conversationId: 'c1', ...extra });

// What the classifier reads off an inter-agent row: origin from an agent, source 'a2a'.
const a2aOrigin = { kind: 'agent', channel: 'a2a', senderName: null, senderId: null, threadId: null, intent: null, authorized: true };
const a2aRow = (id: string, content: string): Row =>
  textRow(id, content, { source: 'a2a', origin: a2aOrigin });

describe('the last answer of each turn is found once', () => {
  it('keys each run on its last texted row, with only that run\'s calls', () => {
    const rows: Row[] = [
      userRow('u1'),
      toolRow('a1', [{ id: 't1', name: 'read_file', input: { path: '/one' } }]),
      textRow('a2', 'first answer'),
      userRow('u2'),
      toolRow('a3', [{ id: 't2', name: 'read_file', input: { path: '/two' } }]),
      textRow('a4', 'second answer'),
    ];
    const ends = turnEnds(rows, new Map());
    expect(ends.size).toBe(2);
    expect(ends.get('a2')).toEqual([{ name: 'read_file', input: { path: '/one' } }]);
    expect(ends.get('a4')).toEqual([{ name: 'read_file', input: { path: '/two' } }]);
    expect(ends.has('a1')).toBe(false);
    expect(ends.has('a3')).toBe(false);
  });

  it('takes the later text row as the key of its run, holding the run\'s calls', () => {
    const rows: Row[] = [
      userRow('u1'),
      textRow('a1', 'opening words'),
      toolRow('a2', [{ id: 't1', name: 'read_file', input: { path: '/one' } }]),
      toolRow('a3', [{ id: 't2', name: 'write_file', input: { path: '/two' } }]),
      textRow('a4', 'the answer'),
    ];
    const ends = turnEnds(rows, new Map());
    expect([...ends.keys()]).toEqual(['a4']);
    expect(ends.get('a4')).toEqual([
      { name: 'read_file', input: { path: '/one' } },
      { name: 'write_file', input: { path: '/two' } },
    ]);
    expect(ends.has('a1')).toBe(false);
  });

  it('leaves out a call whose tool result errored', () => {
    const rows: Row[] = [
      userRow('u1'),
      toolRow('a1', [
        { id: 't1', name: 'read_file', input: { path: '/one' } },
        { id: 't2', name: 'read_file', input: { path: '/two' } },
      ]),
      textRow('a2', 'the answer'),
    ];
    const resultById = new Map<string, { isError: boolean }>([['t2', { isError: true }]]);
    const ends = turnEnds(rows, resultById);
    expect(ends.get('a2')).toEqual([{ name: 'read_file', input: { path: '/one' } }]);
  });

  it('puts no key on a run that never texted, on a working note, or on a background row', () => {
    // Only tool rows: the run has calls but no answer text.
    expect(turnEnds([userRow('u1'), toolRow('a1', [{ id: 't1', name: 'read_file' }])], new Map()).size).toBe(0);
    // A working-note row is drafting, never the answer.
    expect(turnEnds([userRow('u1'), textRow('a1', 'drafting...', { displayKind: 'working-note' })], new Map()).size).toBe(0);
    // A background row (no conversation) never becomes the key.
    expect(turnEnds([userRow('u1'), textRow('a1', 'engine words', { conversationId: null })], new Map()).size).toBe(0);
  });

  it('keeps the rows after a hidden agent-to-agent user row in the earlier run', () => {
    const rows: Row[] = [
      userRow('u1'),
      textRow('a1', 'the answer'),
      { ...userRow('u2', 'an agent asked something'), source: 'a2a', origin: a2aOrigin }, // hidden in regular mode: must not start a new run
      toolRow('a3', [{ id: 't3', name: 'read_file', input: { path: '/three' } }]),
    ];
    const ends = turnEnds(rows, new Map());
    expect(ends.size).toBe(1);
    expect(ends.get('a1')).toEqual([{ name: 'read_file', input: { path: '/three' } }]);
    expect(ends.has('u2')).toBe(false);
  });

  it('keeps the earlier visible answer as the key when a hidden agent-to-agent reply follows it', () => {
    const rows: Row[] = [
      userRow('u1'),
      textRow('a1', 'the real answer'),
      a2aRow('a2', 'a reply to another agent'),
    ];
    const ends = turnEnds(rows, new Map());
    expect(ends.size).toBe(1);
    expect(ends.has('a1')).toBe(true);
    expect(ends.has('a2')).toBe(false);
  });
});