// Each clause proves one gate row of `gatesForCall` and names the row it covers.
// The last clause asserts the covered set is exactly the declared set of rows.

import { describe, it, expect, afterAll, vi } from 'vitest';

vi.mock('../../../config/platform.js', async () => {
  const actual = await vi.importActual<typeof import('../../../config/platform.js')>('../../../config/platform.js');
  return {
    ...actual,
    isPrimaryAgent: (id: string) => id === 'primary',
    isHealerAgent: (id: string) => id === 'healer',
    isPMAgent: (id: string) => id === 'pm',
    isTrainerAgent: () => false,
  };
});
import path from 'node:path';

import { gatesForCall, PRIMARY_ONLY_TOOLS, type ToolGate } from '../gates.js';

/** Which rows the clauses below claim to cover. Filled by `covers()`. */
const covered = new Set<string>();

function rowsFor(name: string, args: Record<string, unknown> = {}): ToolGate[] {
  return gatesForCall(name, args);
}

// effect doors only: the category grant is orthogonal to what callers count here
function effectRows(name: string, args: Record<string, unknown> = {}): string[] {
  return rowsFor(name, args).filter((g) => g.kind !== 'category').map((g) => g.row);
}

function covers(row: string, gates: ToolGate[]): ToolGate {
  covered.add(row);
  const gate = gates.find((g) => g.row === row);
  expect(gate, `row ${row} produced no gate`).toBeDefined();
  return gate as ToolGate;
}

describe('the seventeen rows, one clause each', () => {
  it('row 1 — file_read / file_list: manifest file-read scope on args.path', () => {
    for (const name of ['file_read', 'file_list']) {
      const g = covers('1', rowsFor(name, { path: '/tmp/x' }));
      expect(g.kind).toBe('fs');
      expect(g.kind === 'fs' && g.effect).toBe('fs_read');
    }
  });

  it('row 2 — file_write / file_append / file_patch: manifest file-write scope on args.path', () => {
    for (const name of ['file_write', 'file_append', 'file_patch']) {
      const g = covers('2', rowsFor(name, { path: '/tmp/x' }));
      expect(g.kind === 'fs' && g.effect).toBe('fs_write');
    }
    // file_patch reads the file it edits, so its read is asked too.
    expect(effectRows('file_patch', { path: '/tmp/x' })).toEqual(['1', '2']);
  });

  // row 3 spans two doors, `3` for exec and `3s` for shell
  it('row 3 — exec({argv}): the proc grant, argv-no-shell', () => {
    const g = covers('3', rowsFor('exec', { argv: ['ls'] }));
    expect(g.kind).toBe('proc');
    // even a malformed call gets the gate: the shape is refused at the gate
    expect(effectRows('exec', {})).toEqual(['3']);
  });

  it('row 3s — shell({script}): the shell grant, the /bin/zsh door', () => {
    const g = covers('3s', rowsFor('shell', { script: 'ls | wc -l' }));
    expect(g.kind).toBe('shell');
    // The two doors are DISJOINT: neither tool picks up the other's gate.
    expect(effectRows('exec', { argv: ['ls'] })).toEqual(['3']);
    expect(effectRows('shell', { script: 'ls' })).toEqual(['3s']);
  });

  it('row 4 — spawn_agent: can_spawn_agents', () => {
    const g = covers('4', rowsFor('spawn_agent', { name: 'w', system_prompt: 'x' }));
    expect(g.kind).toBe('spawn');
  });

  it('row 5 — web_fetch: network_domains on the URL host', () => {
    const g = covers('5', rowsFor('web_fetch', { url: 'https://example.com' }));
    expect(g.kind).toBe('net');
    expect(g.kind === 'net' && g.subAgentsOnly).toBeUndefined();
  });

  it('row 6 — web_search: net egress with NO url argument (a FIXED host)', () => {
    // no argument to scan, so the empty call proves the declared gate exists
    const g = covers('6', rowsFor('web_search', {}));
    expect(g.kind).toBe('net');
  });

  // the iMessage wall reads the agent's channel grant, not its identity
  it('row 7 — imessage_send / imessage_list_contacts: the iMessage channel wall', () => {
    for (const name of ['imessage_send', 'imessage_list_contacts']) {
      const g = covers('7', rowsFor(name, {}));
      expect(g.kind).toBe('channel');
      expect(g.kind === 'channel' && g.channel).toBe('imessage');
    }
  });

  it('row 8 — the PM allowlist, keyed on the OPERATION and not the tool name', () => {
    // the gate keys the operation, so other actions on the verb stay open
    const g = covers('8', rowsFor('work_validate', { action: 'retask' }));
    expect(g.kind).toBe('pm_only_operation');
    expect(g.kind === 'pm_only_operation' && g.operation).toBe('work_validate:retask');
    // a decision is not PM-only: the decision door itself says who decides
    expect(rowsFor('work_validate', { action: 'decide' }).some((x) => x.kind === 'pm_only_operation')).toBe(false);
    // the half a name-keyed rule gets wrong: an off-list operation is not gated
    expect(rowsFor('work_update', { action: 'get' }).some((x) => x.kind === 'pm_only_operation')).toBe(false);
    expect(rowsFor('work_update', { action: 'reassign' }).some((x) => x.kind === 'pm_only_operation')).toBe(false);
    for (const action of ['retask']) {
      expect(
        rowsFor('work_validate', { action }).some((x) => x.kind === 'pm_only_operation'),
        `work_validate(action=${action}) must still meet the PM gate`,
      ).toBe(true);
    }
  });

  it('row 9 — PRIMARY_ONLY_TOOLS: owner-facing controls', () => {
    for (const name of PRIMARY_ONLY_TOOLS) {
      const g = covers('9', rowsFor(name, {}));
      expect(g.kind).toBe('primary_only');
    }
    // the surface strip uses this same constant, so there is one list to keep true
    expect(PRIMARY_ONLY_TOOLS.has('apply_update')).toBe(true);
    expect(PRIMARY_ONLY_TOOLS.has('reset_session'), 'reset_session is deliberately OUT — row 10 owns it').toBe(false);
  });

  it('row 10 — reset_session: primary OR the Healer, and the Healer keeps it', () => {
    const g = covers('10', rowsFor('reset_session', {}));
    expect(g.kind).toBe('primary_or_healer');
  });

  it('row 11 — kill_agent: only the creator dismisses', () => {
    const g = covers('11', rowsFor('kill_agent', { agent_id: 'a1' }));
    expect(g.kind).toBe('creator_only');
    expect(g.kind === 'creator_only' && g.entity).toBe('agent');
  });

  it('row 12 — delete_group: the same contract for squads', () => {
    const g = covers('12', rowsFor('delete_group', { group_id: 'g1' }));
    expect(g.kind).toBe('creator_only');
    expect(g.kind === 'creator_only' && g.entity).toBe('group');
    // also in PRIMARY_ONLY_TOOLS, so it carries rows 9 and 12, in this order
    expect(effectRows('delete_group', { group_id: 'g1' })).toEqual(['9', '12']);
  });

  it('row 13 — dreamer_run_now / cost_summary: owner-facing', () => {
    for (const name of ['dreamer_run_now', 'cost_summary']) {
      const g = covers('13', rowsFor(name, {}));
      expect(g.kind).toBe('primary_only');
    }
  });

  it('rows 14a + 14b — web_browse holds TWO gates, and one authorize() cannot express it', () => {
    // system_control always; the net gate only when a sub-agent navigates a url
    const navigate = rowsFor('web_browse', { action: 'navigate', url: 'https://example.com' });
    const a = covers('14a', navigate);
    expect(a.kind).toBe('system_control');
    const b = covers('14b', navigate);
    expect(b.kind).toBe('net');
    expect(b.kind === 'net' && b.subAgentsOnly).toBe(true);

    expect(effectRows('web_browse', { action: 'click' })).toEqual(['14a']);
    expect(effectRows('web_browse', { action: 'navigate' })).toEqual(['14a']);
  });

  it('row 14c: office_create_presentation: a sub-agent net gate only when the deck names a picture address', () => {
    const g = covers('14c', rowsFor('office_create_presentation', { slides: [{}, { image_url: 'https://example.com/a.png' }] }));
    expect(g.kind === 'net' && g.subAgentsOnly).toBe(true);
    expect(rowsFor('office_create_presentation', { slides: [{ title: 'x' }] }).some((x) => x.row === '14c')).toBe(false);
  });

  it('row 15 — the HID / screen family, with the CATEGORY derived', () => {
    const expected: Record<string, string> = {
      mouse_click: 'mouse', mouse_move: 'mouse', keyboard_type: 'keyboard',
      screen_screenshot: 'screen',
    };
    for (const [name, category] of Object.entries(expected)) {
      const g = covers('15', rowsFor(name, {}));
      expect(g.kind).toBe('system_control');
      expect(g.kind === 'system_control' && g.category, `${name} must derive category ${category}`).toBe(category);
    }
  });

  // osascript needs the script authorized, so it is its own gate kind
  it('row 15 — applescript_run is its OWN class, not a system_control category', () => {
    const g = covers('15', rowsFor('applescript_run', { script: 'display dialog "hi"' }));
    expect(g.kind).toBe('applescript');
    expect(effectRows('applescript_run', { script: 'x' })).toEqual(['15']);
  });

  // every credential call carries a credential gate, naming its service
  it('row 16 — the credential store: a service the agent was not granted', () => {
    const g = covers('16', rowsFor('credential_delete', { service_name: 'stripe_live' }));
    expect(g.kind).toBe('credential');
    expect(g.kind === 'credential' && g.service).toBe('stripe_live');
    // `credential_list` names no service: it gates on holding ANY grant.
    const list = covers('16', rowsFor('credential_list', {}));
    expect(list.kind === 'credential' && list.service).toBeNull();
  });

  // every tool the index names carries the category grant; unindexed tools do not
  it('row 17 — the positive category grant: a tool in a group the agent was not granted', () => {
    const g = covers('17', rowsFor('imessage_send', {}));
    expect(g.kind).toBe('category');
    // an unindexed tool mints no gate: the grant covers only declared groups
    expect(rowsFor('user_gmail_inbox', {}).some((x) => x.row === '17')).toBe(false);
  });

  // covered is only complete once every clause has run, and vitest shuffles
  afterAll(() => {
    expect([...covered].sort()).toEqual(
      ['1', '10', '11', '12', '13', '14a', '14b', '14c', '15', '16', '17', '2', '3', '3s', '4', '5', '6', '7', '8', '9'],
    );
  });
});

describe('what the loop does NOT gate', () => {
  it('a path the platform picks mints no file gate; a path the caller names does', () => {
    // `tts_create` writes into the calling agent's uploads directory, a path no argument names.
    for (const name of ['tts_create', 'work_update', 'vault_remember']) {
      const gates = rowsFor(name, { path: '/tmp/x', url: 'https://example.com', command: 'ls', argv: ['ls'], script: 'ls' });
      expect(gates.every((g) => g.row === '17'), `${name}'s only gate is the category grant`).toBe(true);
    }
    expect(effectRows('send_to_agent', { attach_paths: ['/tmp/x'] })).toEqual(['1']);
  });
});
