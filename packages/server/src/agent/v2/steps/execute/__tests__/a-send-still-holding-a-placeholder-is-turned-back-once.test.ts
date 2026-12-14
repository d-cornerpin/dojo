// A helper's send, call opening or calendar event with guests whose words still hold a template placeholder is turned
// back once with the placeholders named; the corrected call, or the same call again, goes. The main agent is not held.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../../../db/migrations.js';
import { initState } from '../../../state.js';
import { runRefusalGates } from '../refusal-gates.js';

const HELPER = 'placeholder-helper';
const MAIN = 'primary';   // the main agent's id in a new Dojo
const TAIL = ' If it should go as it is, repeat the exact same call now and it will go.';
let made = 0;

/** One call through the gates: the refusal's words, or null when the call goes. */
function gate(agentId: string, name: string, args: Record<string, unknown>, seen = new Set<string>()): string | null {
  const state = initState({ agentId, turnNumber: 1, lastUserMessageContent: null } as never);
  return runRefusalGates(state as never, { id: `c-${made += 1}`, name, arguments: args } as never,
    { agentId, turnNumber: 1, turnCtx: { refusedOnceSigs: seen }, result: { toolCalls: [] } } as never).refusal?.content ?? null;
}

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); });

describe('a send still holding a placeholder is turned back once', () => {
  it('a helper: a text with two placeholders is turned back naming both; the same call then goes, and so does the corrected text', () => {
    const seen = new Set<string>();
    const draft = { recipient: '+13035550111', message: 'Hi [Name], see you at [Time]' };
    expect(gate(HELPER, 'imessage_send', draft, seen)).toBe('[Engine: nothing ran] Not sent. It still holds "[Name]", "[Time]", which look like '
      + 'placeholders left from a template. Put the real values in and send it.' + TAIL);
    expect(gate(HELPER, 'imessage_send', draft, seen)).toBeNull();
    expect(gate(HELPER, 'imessage_send', { ...draft, message: 'Hi Sam, see you at nine.' }, new Set())).toBeNull();
  });

  it('the main agent: a text with a placeholder goes at once', () => {
    expect(gate(MAIN, 'imessage_send', { recipient: '+13035550111', message: 'Hi [Name]' })).toBeNull();
  });

  it('a helper: a mail whose subject holds {{first_name}} is turned back naming it', () => {
    expect(gate(HELPER, 'gmail_send', { to: 'person@example.com', subject: 'Hello {{first_name}}', body: 'The plan is attached.' }))
      .toBe('[Engine: nothing ran] Not sent. It still holds "{{first_name}}", which looks like a placeholder left from a template. '
        + 'Put the real value in and send it.' + TAIL);
  });

  it('a helper: an event is checked only when it emails its guests', () => {
    const event = { title: 'Call with [Client Name]', start: '2026-03-25T10:00:00-07:00', end: '2026-03-25T11:00:00-07:00' };
    expect(gate(HELPER, 'calendar_create', { ...event, attendees: ['guest@example.com'] })).toContain('It still holds "[Client Name]", which looks like');
    expect(gate(HELPER, 'calendar_create', { ...event, attendees: ['guest@example.com'] }))
      .toBe('[Engine: nothing ran] Not created. It still holds "[Client Name]", which looks like a placeholder left from a template. '
        + 'Put the real value in and send it. If it should go as it is, repeat the exact same call now and it will be created.');
    expect(gate(HELPER, 'calendar_create', event)).toBeNull();
    expect(gate(HELPER, 'calendar_create', { ...event, attendees: ['guest@example.com'], notify_guests: false })).toBeNull();
    expect(gate(HELPER, 'calendar_create_ms', { ...event, title: 'Call', description: 'Agenda for [Date]', attendees: ['guest@example.com'] }))
      .toContain('It still holds "[Date]", which looks like');
  });

  it('a helper: a link in square brackets, a footnote mark and a subject tag are not placeholders', () => {
    expect(gate(HELPER, 'gmail_send', { to: 'person@example.com', subject: '[EXTERNAL] The report', body: 'See [link](https://example.com/r) and note [1].' })).toBeNull();
  });

  it('a helper: a message to another agent and a draft are never checked', () => {
    expect(gate(HELPER, 'send_to_agent', { agent: 'Librarian', intent: 'FYI', payload: 'Sign it as [Your name].' })).toBeNull();
    expect(gate(HELPER, 'gmail_draft', { to: 'person@example.com', subject: 'Hello {{first_name}}', body: 'Dear [Name],' })).toBeNull();
  });
});
