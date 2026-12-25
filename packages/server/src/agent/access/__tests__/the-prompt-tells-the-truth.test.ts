// ════════════════════════════════════════════════════════════════════════════════
// THE PROMPT TELLS THE TRUTH (UX-ACCESS A4, scope item 1) — RED-first.
//
// A1 §6.5 handed this here in writing:
//
//   > Surface truth for channel tools. Every agent is still ADVERTISED
//   > `imessage_send` and refused at the door, as at HEAD. Stripping it by grant
//   > would move ~110 agents' tool indexes — a prompt change A1 is committed to
//   > not making. A4 owns prompt/capability truth.
//
// And the plan's DESIGN names the layer: *"Enforcement at every layer,
// `can_spawn_agents`-style: MODEL'S TOOL LIST · executor gate · handler walls ·
// channel doors take agent identity … · prompt/capability truth"*.
//
// THE SURFACE: a `SEND_TO_PEOPLE` tool whose channel is not granted leaves
// `getFilteredTools`. Because `generateToolsGuidance_v2`'s per-tool blocks are
// keyed on that list, the `## iMessage` paragraph stops being emitted with no
// second rule anywhere.
//
// MEASURED BEFORE BUILDING, on the owner's live database at `ac945a99`: 105 of
// 111 agents were advertised exactly six tools they hold no grant for —
// `imessage_send`, `imessage_list_contacts`, `sms_send`, `voice_call`,
// `voice_call_end`, `voice_call_status` — and every one of the six is refused
// for those agents at a door that already reads `mayUseChannel`. §3 is that
// measurement as a property: nothing that is stripped was ever permitted.
//
// RED AT `ac945a99`: `getFilteredTools` for an agent with no channel grant
// still returns `imessage_send`.
// ════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-a4-prompt', 'dojo.db'),
  };
});

vi.mock('../../../config/platform.js', async () => {
  const actual = await vi.importActual<typeof import('../../../config/platform.js')>('../../../config/platform.js');
  return {
    ...actual,
    isPrimaryAgent: (id: string) => id === 'primary',
    isPMAgent: (id: string) => id === 'pm',
    isHealerAgent: () => false,
    isTrainerAgent: () => false,
    getPrimaryAgentId: () => 'primary',
    getPrimaryAgentName: () => 'Primary',
    getOwnerName: () => 'Householder',
  };
});

// Every transport a send tool ends in, recorded and never run.
const reached = vi.hoisted((): string[] => []);

vi.mock('../../../google/tools-write.js', async (actual) => ({
  ...(await actual<typeof import('../../../google/tools-write.js')>()),
  executeGoogleWriteTool: async (name: string) => { reached.push(name); return 'ok'; },
}));
vi.mock('../../../microsoft/tools-write.js', async (actual) => ({
  ...(await actual<typeof import('../../../microsoft/tools-write.js')>()),
  executeMicrosoftWriteTool: async (name: string) => { reached.push(name); return 'ok'; },
}));
vi.mock('../../../twilio/sms-outbound.js', async (actual) => ({
  ...(await actual<typeof import('../../../twilio/sms-outbound.js')>()),
  executeSmsSend: async () => { reached.push('sms'); return { ok: false, message: 'stub' }; },
}));
vi.mock('../../../twilio/voice-outbound.js', () => ({
  executeVoiceCall: async () => { reached.push('call'); return { ok: false, message: 'stub' }; },
  executeVoiceCallEnd: () => { reached.push('hang up'); return { ok: false, message: 'stub' }; },
  executeVoiceCallStatus: () => { reached.push('status'); return { ok: true, message: 'stub' }; },
}));

import { runMigrations } from '../../../db/migrations.js';
import { executeTool } from '../../tools/index.js';
import { getFilteredTools } from '../../tools/surface.js';
import { generateToolsGuidance_v2 } from '../../../prompt/assembler.js';
import { forgetAccessGrants, mayUseChannel } from '../read.js';
import { channelForTool } from '../channels.js';
import { deriveLegacyGrants } from '../derive.js';
import { SEND_TO_PEOPLE } from '../../sensei-policy.js';
import type { AccessGrants } from '@dojo/shared';

const db = (): Database.Database => mockDb.current!;

function agent(
  id: string,
  opts: { classification?: string; permissions?: Record<string, unknown>; grants?: (g: AccessGrants) => void } = {},
): void {
  // `created_by` is explicit: the column DEFAULTS to `'system'`, and
  // `getAgentPermissions` reads `spawn_depth === 0 && created_by === 'system'`
  // as THE platform-seeded primary and answers `PRIMARY_AGENT_PERMISSIONS`
  // whatever the row stores. A fixture that forgets this silently tests an
  // agent that holds everything — which is exactly how a truth test passes
  // while the truth function does nothing.
  db().prepare(
    `INSERT INTO agents (id, name, status, classification, created_by, spawn_depth, session_started_at)
     VALUES (?, ?, 'idle', ?, ?, 1, '1970-01-01')`,
  ).run(id, id, opts.classification ?? 'apprentice', id === 'primary' ? 'system' : 'primary');
  forgetAccessGrants();
  const doc: Record<string, unknown> = { ...(opts.permissions ?? {}) };
  if (opts.grants) {
    const g = deriveLegacyGrants(id);
    opts.grants(g);
    doc.grants = g;
  }
  if (Object.keys(doc).length > 0) {
    db().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify(doc), id);
  }
  forgetAccessGrants();
}

const names = (id: string): string[] => getFilteredTools(id).map((t) => t.name);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  forgetAccessGrants();
});

// ════════════════════════════════════════════════════════════════════════════════
// 2 · THE SURFACE STRIP — the model's tool list stops naming ungranted channels
// ════════════════════════════════════════════════════════════════════════════════

describe('the channel tools leave the advertised surface', () => {
  it('⚠ THE SIX MEASURED NAMES GO, FOR AN AGENT WITH NO CHANNEL GRANT', () => {
    agent('nogrant', { grants: (g) => { g.channels.master = false; } });
    const advertised = names('nogrant');
    for (const tool of ['imessage_send', 'imessage_list_contacts', 'sms_send', 'voice_call', 'voice_call_end', 'voice_call_status']) {
      expect(advertised, `${tool} is not advertised`).not.toContain(tool);
    }
  });

  it('the primary keeps every one of them — the strip is a grant, not a role', () => {
    agent('primary');
    const advertised = names('primary');
    for (const tool of ['imessage_send', 'sms_send', 'voice_call']) {
      expect(advertised, `${tool} stays for a holder`).toContain(tool);
    }
  });

  it('A GRANT ON ONE CHANNEL RESTORES ONLY THAT CHANNEL\'S TOOLS', () => {
    agent('operator', { grants: (g) => { g.channels.master = true; g.channels.imessage = 'owner'; } });
    const advertised = names('operator');
    expect(advertised).toContain('imessage_send');
    expect(advertised).toContain('imessage_list_contacts');
    expect(advertised).not.toContain('sms_send');
    expect(advertised).not.toContain('voice_call');
  });

  it('the ÜBER TOGGLE governs the strip, because `channelTierOf` governs the reader', () => {
    // Owner ruling 1 held at a surface it was never written into: the per-channel
    // value survives under a false master and is inert, so the tool stays off the
    // list until the master comes back on.
    agent('muted', { grants: (g) => { g.channels.master = false; g.channels.imessage = 'all'; } });
    expect(names('muted')).not.toContain('imessage_send');
  });

  it('a tool that reaches NOBODY is never touched by this filter', () => {
    agent('nogrant', { grants: (g) => { g.channels.master = false; } });
    const advertised = names('nogrant');
    for (const tool of ['send_to_agent', 'file_read', 'vault_search']) {
      expect(channelForTool(tool), `${tool} reaches no channel`).toBeNull();
      expect(advertised, `${tool} survives`).toContain(tool);
    }
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// 3 · THE SAFETY PROPERTY — nothing stripped was ever permitted
// ════════════════════════════════════════════════════════════════════════════════

describe('the strip removes advertisement and never capability', () => {
  // Arguments every send tool can get as far as its transport with.
  const ARGS = {
    recipient: '+15555550100', to: 'a@example.com', message: 'hi', body: 'hi', subject: 's',
    message_id: 'm1', chat_id: 'c1', team_id: 't1', channel_id: 'ch1', content: 'hi', call_id: 'k1',
  };
  const holder = (id: string, channels: boolean): void => agent(id, { grants: (g) => {
    g.integrations.google = { agent: 'full', user: 'full' };
    g.integrations.microsoft = { agent: 'full', user: 'full' };
    g.channels = channels
      ? { master: true, imessage: 'all', sms: 'all', voice: 'all', email: 'all', teams: 'all' }
      : { ...g.channels, master: false };
  } });

  it('⚠ EVERY SEND_TO_PEOPLE TOOL IS REFUSED BEFORE ITS TRANSPORT, AND RUNS ONCE GRANTED', async () => {
    // Spied, not mocked: the bridge sits in an import cycle with the handlers, and a mock factory misses them.
    vi.spyOn(await import('../../../services/imessage-bridge.js'), 'getSafeSenders')
      .mockImplementation(() => { reached.push('safe senders'); return []; });
    holder('nogrant', false);
    holder('granted', true);
    for (const name of SEND_TO_PEOPLE) {
      reached.length = 0;
      const refused = await executeTool('nogrant', { id: `no-${name}`, name, arguments: { ...ARGS } });
      expect(refused.result.isError, `${name} is refused`).toBe(true);
      expect(refused.result.content, `${name} is refused for the channel`).toMatch(/grant|not have permission|Permission denied/i);
      expect(reached, `${name}: nothing left the box`).toEqual([]);

      await executeTool('granted', { id: `yes-${name}`, name, arguments: { ...ARGS } });
      expect(reached.length, `${name}: the control reaches its transport`).toBeGreaterThan(0);
    }
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// 4 · THE GUIDANCE FOLLOWS THE LIST — no second rule was written
// ════════════════════════════════════════════════════════════════════════════════

describe('the tool guidance stops claiming the capability', () => {
  it('⚠ THE `## iMessage` BLOCK IS GONE FOR AN AGENT WITH NO CHANNEL GRANT', () => {
    agent('nogrant', { grants: (g) => { g.channels.master = false; } });
    const guidance = generateToolsGuidance_v2('nogrant');
    expect(guidance).not.toContain('## iMessage');
    expect(guidance).not.toContain(`texts Householder via iMessage`);
  });

  it('and it is BACK the moment the channel is granted', () => {
    agent('operator', { grants: (g) => { g.channels.master = true; g.channels.imessage = 'owner'; } });
    const guidance = generateToolsGuidance_v2('operator');
    expect(guidance).toContain('## iMessage');
  });

  it('the block was never re-keyed — it still reads the tool list, which is the point', () => {
    // If someone later adds a second `mayUseChannel` check inside the guidance,
    // there are two rules for one fact again. The guidance must remain a pure
    // function of what the surface advertised: no channel grant → no tool → no
    // block, all through one filter.
    agent('operator', { grants: (g) => { g.channels.master = true; g.channels.imessage = 'owner'; } });
    expect(names('operator')).toContain('imessage_send');
    expect(generateToolsGuidance_v2('operator')).toContain('## iMessage');
    agent('nogrant', { grants: (g) => { g.channels.master = false; } });
    expect(names('nogrant')).not.toContain('imessage_send');
    expect(generateToolsGuidance_v2('nogrant')).not.toContain('## iMessage');
  });
});
