// A tool-turn row's stored display tier matches what the client draws: all-bookkeeping rows
// stamp agent-only, one real block keeps user-visible, both sides via one shared classifier.

import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { classifyMessageForDisplay, classifyTool, toolBadgeTier } from '@dojo/shared';
import { SUB_AGENT_ALWAYS_LOADED, PRIMARY_AGENT_ALWAYS_LOADED } from '../../tools/tool-docs.js';
import { toolDefinitions } from '../../agent/tools/definitions.js';
import { FX } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

const row = (blocks: unknown[]) => ({
  role: 'assistant' as const,
  lane: 'owner' as const,
  content: JSON.stringify(blocks),
});

const tool = (name: string, input: Record<string, unknown> = {}) =>
  ({ type: 'tool_use', id: `call_${name}`, name, input });

// The six tool-turn rows as stored, keyed by their seq.
const S1 = {
  58421: [tool('load_tool_docs', { tools: ['web_search', 'web_fetch'] }), tool('work_update', { action: 'list' })],
  58423: [tool('work_update', { action: 'status', status: 'in_progress', task_id: 'placeholder' })],
  58425: [tool('load_tool_docs', { tools: ['work_open', 'work_note'] }),
          tool('web_search', { query: 'best note-taking apps 2026 comparison', count: 8 }),
          tool('web_search', { query: 'best note-taking app 2026 fast reliable search', count: 8 })],
  58427: [tool('work_open', { kind: 'task', title: `Research note-taking apps for ${FX.n11}` }),
          tool('web_fetch', { url: 'https://www.pcmag.com/picks/the-best-note-taking-apps' }),
          tool('web_fetch', { url: 'https://zapier.com/blog/best-note-taking-apps/' })],
  58429: [tool('web_fetch', { url: 'https://unstar.app/blog/ranked-2026' }),
          tool('web_fetch', { url: 'https://toolradar.com/guides/best-note-taking-apps' })],
  58431: [tool('work_update', { action: 'status', status: 'complete', task_id: '11985f2e-b8b7-40df-a510-9512efc4c44b' })],
};

// The client's regular-mode chip filter, transcribed so the stored tier is checked against it.
const chipsTheClientWouldDraw = (blocks: Array<{ type: string; name?: string; input?: Record<string, unknown> }>) =>
  blocks.filter((b) => b.type === 'tool_use' && b.name && classifyTool(b.name, b.input) !== 'bookkeeping');

describe('T5 — the stored tier tells the truth about a tool-turn row', () => {
  it('THE RED: S1 58421/58423/58431 are all bookkeeping and stamp agent-only', () => {
    for (const seq of [58421, 58423, 58431] as const) {
      const got = classifyMessageForDisplay(row(S1[seq]));
      expect(got.tier, `seq ${seq}`).toBe('agent-only');
      expect(chipsTheClientWouldDraw(S1[seq] as never), `seq ${seq} draws no chip`).toHaveLength(0);
    }
  });

  it('CONTROL: a row with any non-bookkeeping block stays user-visible', () => {
    for (const seq of [58425, 58427, 58429] as const) {
      const got = classifyMessageForDisplay(row(S1[seq]));
      expect(got.tier, `seq ${seq}`).toBe('user-visible');
      expect(chipsTheClientWouldDraw(S1[seq] as never).length, `seq ${seq} draws chips`).toBeGreaterThan(0);
    }
  });

  it('CONTROL: the KIND is untouched — every one of the six still classifies tool-turn', () => {
    // message-store reads `.kind` off this classifier too, so it must stay put as the tier moves.
    for (const seq of [58421, 58423, 58425, 58427, 58429, 58431] as const) {
      expect(classifyMessageForDisplay(row(S1[seq])).kind, `seq ${seq}`).toBe('tool-turn');
    }
  });

  it('THE ANTI-DRIFT PROPERTY: stored tier === "the client would draw at least one chip"', () => {
    const cases: Array<Array<{ type: string; name?: string; input?: Record<string, unknown> }>> = [
      ...Object.values(S1) as never,
      [tool('work_update', { action: 'list' })],
      [tool('web_search', { query: 'x' })],
      [tool('exec', { cmd: 'ls' })],
      [tool('show_to_user', {})],
      [tool('load_tool_docs', {}), tool('list_agents', {}), tool('vault_search', {})],
      [tool('load_tool_docs', {}), tool('exec', { cmd: 'ls' })],
      [tool('work_open', { kind: 'reminder', what: 'call mum', when: '2026-08-17T09:00' })],
      [tool('work_open', { kind: 'task', title: 'Research note-taking apps' })],
      [tool('shell', { script: 'ls ~/notes | wc -l' })],
      [tool('canvas_render', { path: '/x/report.md' }), tool('open_browser', { url: 'https://example.com' })],
    ];
    for (const blocks of cases) {
      const tier = classifyMessageForDisplay(row(blocks)).tier;
      const draws = chipsTheClientWouldDraw(blocks).length > 0;
      expect(tier === 'user-visible', JSON.stringify(blocks.map((b) => b.name))).toBe(draws);
    }
  });

  it('the fold is `toolBadgeTier` itself — no second copy of the rule exists', () => {
    expect(toolBadgeTier(classifyTool('work_update'))).toBe('agent-only');
    expect(toolBadgeTier(classifyTool('web_search'))).toBe('user-visible');
  });

  it('a row that is NOT purely tool_use blocks is left alone', () => {
    // A non-tool block is content the chip filter does not govern, so the tools alone cannot set the tier.
    const mixed = [{ type: 'text', text: 'Let me check the board.' }, tool('work_update', { action: 'list' })];
    expect(classifyMessageForDisplay(row(mixed)).tier).toBe('user-visible');
  });
});

describe('T5 — the always-loaded asymmetry that invented a task id', () => {
  it('THE RED: a sub-agent carries work_open, not just work_update', () => {
    expect(SUB_AGENT_ALWAYS_LOADED).toContain('work_open');
    expect(SUB_AGENT_ALWAYS_LOADED).toContain('work_update');
  });

  it('the sub-agent list stops being the odd one out', () => {
    // A load_tool_docs round-trip is friction, so both work verbs belong in every always-loaded list.
    for (const verb of ['work_open', 'work_update']) {
      expect(PRIMARY_AGENT_ALWAYS_LOADED, `primary/${verb}`).toContain(verb);
      expect(SUB_AGENT_ALWAYS_LOADED, `sub-agent/${verb}`).toContain(verb);
    }
  });

  it('THE RED: work_update.task_id declares that the id must already exist', () => {
    const def = toolDefinitions.find((d) => d.name === 'work_update');
    expect(def, 'work_update is declared').toBeTruthy();
    const desc = String((def!.input_schema as { properties: Record<string, { description?: string }> })
      .properties.task_id.description ?? '');
    expect(desc).toMatch(/work_open/);
    expect(desc.toLowerCase()).toMatch(/never invent/);
  });
});
