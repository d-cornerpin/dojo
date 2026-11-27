// When a window cannot hold a conversation, the person gets one card per outage naming the
// repairs they own, cleared when the window fits; the engine's own refusal stays in force.

import { describe, it, expect, beforeEach, vi } from 'vitest';

// The channel is captured, not silenced: what reaches `broadcast` is what these tests check.
const sent: Array<Record<string, unknown>> = [];
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (ev: Record<string, unknown>) => { sent.push(ev); },
}));

import { contextWindowPolicy, assertSystemPromptFits, SystemPromptTooLargeError } from '../budget.js';
import {
  reportStarvedWindow, noteWindowHolds, windowIsStarved, starvedWindowCardText,
  __resetStarvedWindowsForTests,
} from '../window-starvation-card.js';

const AGENT = 'g-starved-agent';

// A 16K window with the whole tool surface: the reserve leaves nothing for the prompt.
const STARVED_POLICY = contextWindowPolicy(16_000, { toolPayloadTokens: 13_000, maxOutputTokens: 4_096 });
const SYSTEM_PROMPT_TOKENS = 6_093;

// A box that is fine, as the control: the same prompt in a window that holds it.
const HEALTHY_POLICY = contextWindowPolicy(200_000, { toolPayloadTokens: 13_000, maxOutputTokens: 4_096 });

beforeEach(() => {
  sent.length = 0;
  __resetStarvedWindowsForTests();
});

describe('a window that cannot hold a conversation says so', () => {
  // the fixture must really be the starved state, or every clause below passes for the wrong reason
  it('the fixture really is starved, and the healthy control really is not', () => {
    expect(STARVED_POLICY.assemblyBudgetTokens, 'a 16K box with the whole surface has almost nothing left')
      .toBeLessThan(SYSTEM_PROMPT_TOKENS);
    expect(STARVED_POLICY.toolAndOutputReserve, 'and the reserve is what took it')
      .toBeGreaterThan(Math.floor(STARVED_POLICY.compactionThreshold * STARVED_POLICY.contextWindow) / 2);
    expect(HEALTHY_POLICY.assemblyBudgetTokens, 'the control holds the same prompt with room over')
      .toBeGreaterThan(SYSTEM_PROMPT_TOKENS);
    // the engine's own verdict on each, so this file and `budget.ts` cannot disagree
    expect(() => assertSystemPromptFits(SYSTEM_PROMPT_TOKENS, STARVED_POLICY)).toThrow(SystemPromptTooLargeError);
    expect(() => assertSystemPromptFits(SYSTEM_PROMPT_TOKENS, HEALTHY_POLICY)).not.toThrow();
  });

  // the starved state broadcasts a card once and marks the agent as starved
  it('cards the person on the starved state', () => {
    expect(reportStarvedWindow(AGENT, SYSTEM_PROMPT_TOKENS, STARVED_POLICY), 'this call is the one that carded').toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'chat:error',
      agentId: AGENT,
      code: 'WINDOW_TOO_SMALL',
      severity: 'error',
      retryable: false,
    });
    expect(windowIsStarved(AGENT)).toBe(true);
  });

  it('ONE OUTAGE, ONE CARD — assembly runs every turn, and a toast per turn is a toast nobody reads', () => {
    for (let turn = 0; turn < 12; turn++) reportStarvedWindow(AGENT, SYSTEM_PROMPT_TOKENS, STARVED_POLICY);
    expect(sent, 'twelve turns, one card').toHaveLength(1);
  });

  it('and the SECOND call says it did not card, so a caller can tell new from continuing', () => {
    expect(reportStarvedWindow(AGENT, SYSTEM_PROMPT_TOKENS, STARVED_POLICY)).toBe(true);
    expect(reportStarvedWindow(AGENT, SYSTEM_PROMPT_TOKENS, STARVED_POLICY)).toBe(false);
  });

  it('two different agents are two different outages', () => {
    reportStarvedWindow(AGENT, SYSTEM_PROMPT_TOKENS, STARVED_POLICY);
    reportStarvedWindow('another-agent', SYSTEM_PROMPT_TOKENS, STARVED_POLICY);
    expect(sent).toHaveLength(2);
    expect(sent.map((e) => e.agentId)).toEqual([AGENT, 'another-agent']);
  });

  // clearing the note ends an outage, so a later one cards on its own
  it('a later outage cards AGAIN once the configuration has changed in between', () => {
    reportStarvedWindow(AGENT, SYSTEM_PROMPT_TOKENS, STARVED_POLICY);
    expect(sent).toHaveLength(1);

    // a configuration change: a shorter tool list, or a bigger model
    noteWindowHolds(AGENT);
    expect(windowIsStarved(AGENT), 'the note is gone').toBe(false);
    expect(sent, 'and recovering is not itself a card').toHaveLength(1);

    expect(reportStarvedWindow(AGENT, SYSTEM_PROMPT_TOKENS, STARVED_POLICY), 'a NEW outage').toBe(true);
    expect(sent).toHaveLength(2);
  });

  it('a fit on an agent that was never starved does nothing at all', () => {
    noteWindowHolds('never-starved');
    expect(sent).toHaveLength(0);
    expect(windowIsStarved('never-starved')).toBe(false);
  });

  // the card's words name repairs the person can actually make
  it('names the two repairs the person actually owns', () => {
    const text = starvedWindowCardText(STARVED_POLICY);
    expect(text, 'a shorter tool list').toMatch(/shorter tool list/);
    expect(text, 'or a bigger window').toMatch(/bigger context window/);
  });

  it('never asks anyone to destroy memory to make room — the instruction the owner abolished', () => {
    const text = starvedWindowCardText(STARVED_POLICY);
    expect(text).toMatch(/nothing here needs deleting/i);
    expect(text, 'no archive, no reset, no wipe, no "your memory is full"')
      .not.toMatch(/archiv|reset|delete your|clear your|wipe|memory is full/i);
  });

  it('makes NO promise that it recovers on its own, because it does not', () => {
    const text = starvedWindowCardText(STARVED_POLICY);
    expect(text).toMatch(/will not start working on its own/i);
    // a self-recovery sentence is true on the compaction card and a lie here
    expect(text).not.toMatch(/resumes by itself|resumes on its own/i);
    reportStarvedWindow(AGENT, SYSTEM_PROMPT_TOKENS, STARVED_POLICY);
    expect(sent[0].retryable, 'a true here would promise a recovery that cannot happen').toBe(false);
  });

  it('leads with the cause that is actually the bigger share of the window', () => {
    // reserve-dominated: the tools took the window, so the card says tools
    expect(starvedWindowCardText(STARVED_POLICY)).toMatch(/tools it has been given take up more/);
    // prompt-dominated: a small reserve leaves no room for the instructions, so tools are not the fix
    const promptDominated = contextWindowPolicy(8_000, { toolPayloadTokens: 200, maxOutputTokens: 512 });
    expect(promptDominated.toolAndOutputReserve)
      .toBeLessThan(Math.floor(promptDominated.compactionThreshold * promptDominated.contextWindow) / 2);
    expect(starvedWindowCardText(promptDominated)).toMatch(/own instructions do not fit/);
  });

  it('and it never tells them to fix the SYSTEM PROMPT, which is the repair they cannot make', () => {
    const text = starvedWindowCardText(STARVED_POLICY);
    expect(text).not.toMatch(/system prompt|soul|instructions' size/i);
    // the engine's own message does name it: that audience is whoever repairs the platform
    expect(new SystemPromptTooLargeError(SYSTEM_PROMPT_TOKENS, STARVED_POLICY).message)
      .toMatch(/the system prompt's size/);
  });

  // the card is additive to the refusal, which keeps throwing on the starved state
  it('the engine still REFUSES — a card instead of a refusal would be the worse outcome', () => {
    expect(() => assertSystemPromptFits(SYSTEM_PROMPT_TOKENS, STARVED_POLICY)).toThrow(SystemPromptTooLargeError);
    const err = new SystemPromptTooLargeError(SYSTEM_PROMPT_TOKENS, STARVED_POLICY);
    expect(err.message, 'and it still names the window').toMatch(/window 16000/);
    expect(err.message, 'the budget').toMatch(/assembly budget of/);
    expect(err.message, 'and the reserve').toMatch(/reserve \d+/);
  });
});
