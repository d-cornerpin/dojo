// The tools array is a declared prefix lane: the always-loaded head keeps its declared
// order and holds the cache breakpoint, so a mid-session load only appends behind it.

import { describe, it, expect, beforeEach } from 'vitest';
import {
  partitionToolsForApiCall,
  filterToolsForApiCall,
  markToolsLoaded,
  clearSessionLoadedTools,
  resetRehydrationForTests,
  DEFAULT_ALWAYS_LOADED_TOOLS,
} from '../../tools/tool-docs.js';
import type { ToolDefinition } from '../../agent/tools/types.js';
import '../../prompt/registry/entries.js';

const AGENT = 'p3t3-prefix-lane';

function tool(name: string): ToolDefinition {
  return { name, description: `doc for ${name}`, input_schema: { type: 'object', properties: {} } } as ToolDefinition;
}

// Deliberately registry order, not always-loaded order.
const PERMITTED = [
  'zzz_session_only',
  'convert_time',
  'aaa_session_only',
  'load_tool_docs',
  'channel_inspect',
  'complete_task',
  'get_current_time',
].map(tool);

const ALWAYS = DEFAULT_ALWAYS_LOADED_TOOLS;

describe('S1 — the tools array is a declared prefix lane', () => {
  beforeEach(() => {
    clearSessionLoadedTools(AGENT);
    resetRehydrationForTests(AGENT);
  });

  it('emits the always-loaded head FIRST, in the order the set DECLARES it', () => {
    const p = partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS);
    expect(p.alwaysLoaded.map((t) => t.name)).toEqual([
      'load_tool_docs', 'complete_task', 'get_current_time', 'convert_time', 'channel_inspect',
    ]);
    expect(p.tools.slice(0, 5).map((t) => t.name)).toEqual(p.alwaysLoaded.map((t) => t.name));
  });

  it('puts the cache breakpoint on the LAST always-loaded tool', () => {
    const p = partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS);
    expect(p.cacheBreakpointIndex).toBe(p.alwaysLoaded.length - 1);
    expect(p.tools[p.cacheBreakpointIndex].name).toBe('channel_inspect');
  });

  it('THE MEASUREMENT S1 EXISTS FOR: loading a tool mid-session leaves the prefix BYTE-IDENTICAL', () => {
    const before = partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS);
    const prefixBefore = JSON.stringify(before.tools.slice(0, before.cacheBreakpointIndex + 1));

    markToolsLoaded(AGENT, ['zzz_session_only']);
    const after = partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS);
    const prefixAfter = JSON.stringify(after.tools.slice(0, after.cacheBreakpointIndex + 1));

    expect(prefixAfter).toBe(prefixBefore);
    expect(after.cacheBreakpointIndex).toBe(before.cacheBreakpointIndex);
    // The tool really arrived, behind the breakpoint, so the equality above is not vacuous.
    expect(after.tools.map((t) => t.name)).toContain('zzz_session_only');
    expect(after.tools.findIndex((t) => t.name === 'zzz_session_only'))
      .toBeGreaterThan(after.cacheBreakpointIndex);

    // This local filter keeps registry order: a newly loaded tool lands at index 0.
    const legacyOrder = (extra?: string) => PERMITTED.filter(
      (t) => ALWAYS.includes(t.name) || t.name === 'load_tool_docs' || t.name === extra,
    );
    const legacyBefore = legacyOrder();
    const legacyAfter = legacyOrder('zzz_session_only');
    expect(JSON.stringify(legacyAfter)).not.toBe(JSON.stringify(legacyBefore));
    expect(legacyAfter[0].name).toBe('zzz_session_only');
    expect(legacyBefore[0].name).not.toBe('zzz_session_only');
    expect(after.tools[0].name).toBe(before.tools[0].name);
  });

  it('is deterministic: two partitions of the same state are byte-identical', () => {
    markToolsLoaded(AGENT, ['aaa_session_only', 'zzz_session_only']);
    const a = JSON.stringify(partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS).tools);
    const b = JSON.stringify(partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS).tools);
    expect(a).toBe(b);

    clearSessionLoadedTools(AGENT);
    markToolsLoaded(AGENT, ['zzz_session_only', 'aaa_session_only']);
    const reversed = partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS);
    expect(reversed.sessionExtras.map((t) => t.name)).toEqual(['zzz_session_only', 'aaa_session_only']);
    // Membership is identical either way; only the tail's order follows the session.
    expect(reversed.tools.map((t) => t.name).sort())
      .toEqual((JSON.parse(a) as Array<{ name: string }>).map((t) => t.name).sort());
    // The cached head must stay byte-identical whatever the load sequence.
    expect(JSON.stringify(reversed.tools.slice(0, reversed.cacheBreakpointIndex + 1)))
      .toBe(JSON.stringify((JSON.parse(a) as unknown[]).slice(0, reversed.cacheBreakpointIndex + 1)));
  });

  it('a tool that is BOTH always-loaded and session-loaded stays in the head, once', () => {
    // `load_tool_docs` marks everything it hands back, including preloaded tools.
    markToolsLoaded(AGENT, ['convert_time']);
    const p = partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS);
    expect(p.tools.filter((t) => t.name === 'convert_time')).toHaveLength(1);
    expect(p.alwaysLoaded.map((t) => t.name)).toContain('convert_time');
    expect(p.sessionExtras.map((t) => t.name)).not.toContain('convert_time');
  });

  it('MEMBERSHIP is unchanged by S1 — only the order moved (no tool added, none removed)', () => {
    markToolsLoaded(AGENT, ['zzz_session_only']);
    const now = filterToolsForApiCall(AGENT, PERMITTED, ALWAYS).map((t) => t.name).sort();
    const alwaysSet = new Set([...ALWAYS, 'load_tool_docs']);
    const legacy = PERMITTED
      .filter((t) => alwaysSet.has(t.name) || t.name === 'zzz_session_only')
      .map((t) => t.name).sort();
    expect(now).toEqual(legacy);
  });

  it('falls back to the end of the array when there is no always-loaded head to cache', () => {
    const p = partitionToolsForApiCall(AGENT, [tool('only_a_session_tool')], []);
    expect(p.alwaysLoaded).toHaveLength(0);
    expect(p.cacheBreakpointIndex).toBe(-1);
  });
});
