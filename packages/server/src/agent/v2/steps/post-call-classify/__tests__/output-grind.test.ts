// ════════════════════════════════════════════════════════════════════════════════════════
// SWEEP-A TB8 JOB 1 — THE GRIND: DETECT, AND RESTART.
//
// The owner's question: *"Should an agent get stuck grinding? How do we detect and
// restart?"* The class, from the record: a model call that reasons endlessly, makes NO tool
// call, produces NO deliverable, and runs to the provider's output cap.
//
// ── STEP 1: THE BOUND, DERIVED FROM THE DURABLE SINK, NEVER INVENTED (#14) ───────────────
// `cost_records` joined to `models` — 19,124 completed model calls carrying a known cap,
// 2026-07-27 → 2026-08-06, spanning all four batteries:
//
//   calls that reached their model's OWN configured `max_output_tokens`      17  (0.089%)
//   … and every recorded runaway is one of them, including T14's pair
//     (2026-08-05 04:31:35, 149,516 ms) and (05:04:04, 142,663 ms) and
//     BATTERY4's single instance (2026-08-06 01:00:54, 169,550 ms)
//   … on TWO different models and TWO different caps (deepseek-v4-flash @16,384
//     ×16, and qwen3.5-9b @32,768 ×1 — 95 input tokens, 417,840 ms)
//
// BOTH NAMED CANDIDATES WERE TESTED AGAINST THAT CORPUS AND BOTH ARE REFUSED, with numbers:
//
//   • DURATION — refused, because the corpus ORDERS THE TWO POPULATIONS WRONG. Legitimate
//     calls run 216.3 s / 212.6 s / 176.9 s / 168.1 s / 166.7 s (output 1.6k–2.9k tokens,
//     no truncation), while recorded runaways go as low as 129.95 s. A duration bound low
//     enough to catch all 17 catches ~26 legitimate calls. There is no ordering here to
//     put a threshold in.
//   • OUTPUT-TOKENS-WITHOUT-A-TOOL-CALL, below the cap — refused on margin. The nearest
//     legitimate call is 16,251 output tokens — 133 tokens, 0.8%, under the 16,384 cap —
//     and it ENDED IN A TOOL CALL after 60,598 reasoning characters, against the runaway's
//     61,633 (1.7% apart). Any sub-cap threshold is a coin flip between the two.
//
// WHAT SEPARATES THEM CATEGORICALLY, at 17/17 caught and 0 of 19,107 false: the call
// exhausted the model's OWN configured output budget and made no tool call. The bound is
// therefore the cap the product already configures per model, not a number chosen here —
// and it is the provider that reports the crossing, so the engine cannot be wrong about it.
//
// ── STEP 2: WHY THE ENGINE NEVER SAW IT — THE CAUSE ─────────────────────────────────────
// `agent/model.ts` reported `stopReason: toolCalls.length > 0 ? 'tool_use' : 'end_turn'` and
// threw the provider's `finish_reason` away. Every OpenAI-compatible call — the entire
// floor-model path — told the engine "the model finished normally" after the provider had
// truncated it. So `outputTruncationClassifier`, whose `TRUNCATION_STOP_REASONS` has held
// `'length'` since it was written, and the empty-response ladder that reads it, have been
// structurally unreachable on that path for their whole lives. The system had the move
// available and could not see the board.
//
// The restart is that ladder, with no new mechanism and no new voice: a steer naming what
// happened (model-visible, OR2), bounded at one by the steer queue's own latch, then the
// EXISTING failure surface — the toast and `reArmIfStrandedNoAnswer()`.
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ToolCall } from '@dojo/shared';

const broadcastSpy = vi.fn();
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: (...a: unknown[]) => broadcastSpy(...(a as [])) }));

import { advance, initState, type AgentTurnState } from '../../../state.js';
import { runEmptyResponse } from '../empty-response.js';
import { steerFired, nextSteer, STEER_PRECEDENCE } from '../../../steer-queue.js';
import { outputTruncationClassifier } from '../../../classifiers/output.js';
import { resolveProviderStopReason } from '../../../../provider-stop-reason.js';   // t239: the one shared rule, for every transport
import type { PostCallClassifyContext } from '../index.js';
import type { TurnAddress } from '../../../turn-address.js';

const reArmSpy = vi.fn();

const modelResult = (
  over: Partial<{ content: string; toolCalls: ToolCall[]; stopReason: string }> = {},
): PostCallClassifyContext['result'] => ({
  content: '', toolCalls: [] as ToolCall[],
  inputTokens: 10, outputTokens: 16_384, stopReason: 'end_turn', ...over,
} as unknown as PostCallClassifyContext['result']);

// t125 — THE FIXTURE NOW SAYS WHO IS WAITING, because the ladder below the grind rung asks.
// `turnCtx`, `hasUnansweredUser` and `triggerRow` are NOT optional on the real
// `PostCallClassifyContext`; this fixture used to omit them and the `as unknown as` cast hid
// it, which is why ungating the empty-response floor surfaced here as an undefined read
// rather than as a changed assertion. These rows are this file's subject stated plainly: a
// GRIND, with nobody waiting — so every grind assertion below is about the grind rung alone
// and never borrows the owed path's behaviour.
const ctxFor = (over: Partial<PostCallClassifyContext> = {}): PostCallClassifyContext => ({
  agentId: 'courier',
  turnNumber: 7,
  chosenConvKey: null,
  result: modelResult(),
  reArmIfStrandedNoAnswer: reArmSpy,
  turnCtx: {
    startAckSteerRequested: false,
    engineStartAckDeliveredThisTurn: false,
    root: null,
  },
  isA2ATurn: false,
  isEngineTurn: false,
  counterpartyIsAgentSender: false,
  hasUnansweredUser: false,
  triggerRow: null,
  ...over,
} as unknown as PostCallClassifyContext);

function freshState(over: Partial<AgentTurnState> = {}): AgentTurnState {
  const base = initState({
    agentId: 'courier', contextWindow: 128_000, isAutoRouted: false,
    configuredModelId: 'test-model', turnNumber: 7, triggeredByIMessage: false,
    triggeredByA2AReplyIntent: null, lastUserMessageContent: 'do the thing',
    lastUserMessageId: 'msg-user-1',
  } as Parameters<typeof initState>[0]);
  return advance(base, { phase: 'postCallClassify', loopCount: 2, modelId: 'test-model', ...over });
}

beforeEach(() => { vi.clearAllMocks(); });

// ────────────────────────────────────────────────────────────────────────────────────────
describe('TB8 JOB 1 — the provider’s own terminal reason reaches the engine', () => {
  it('a truncation is reported, and it is the ONLY thing the synthesis could not say', () => {
    // The bound, arriving as a fact from the provider rather than a threshold we picked.
    expect(resolveProviderStopReason('length', 0)).toBe('length');
    // …and a truncation that still managed a tool call is not hidden behind 'tool_use'.
    expect(resolveProviderStopReason('length', 3)).toBe('length');
  });

  it('the ordinary reasons keep EXACTLY the shape every reader has seen', () => {
    // 'stop' and 'tool_calls' say only what the synthesis already said, so they are left
    // to it — this change adds a signal, it does not re-spell the existing ones.
    expect(resolveProviderStopReason('stop', 0)).toBe('end_turn');
    expect(resolveProviderStopReason('tool_calls', 2)).toBe('tool_use');
    expect(resolveProviderStopReason(null, 0)).toBe('end_turn');
    expect(resolveProviderStopReason(undefined, 1)).toBe('tool_use');
    expect(resolveProviderStopReason('', 0)).toBe('end_turn');
  });

  it('the classifier that was waiting for it accepts it unchanged', () => {
    expect(outputTruncationClassifier({ stopReason: 'length', contentLength: 0, currentBudget: 0 }).truncated).toBe(true);
    expect(outputTruncationClassifier({ stopReason: 'end_turn', contentLength: 0, currentBudget: 0 }).truncated).toBe(false);
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────
describe('TB8 JOB 1 — the grind rung: detect, steer once, then the existing surface', () => {
  it('RUNG 1 — a truncated call with no tool call is steered, not silently re-run', () => {
    const out = runEmptyResponse(freshState(), ctxFor({
      result: modelResult({ stopReason: 'length', content: '', toolCalls: [] }),
    }));
    expect(out.directive).toBe('continue');
    if (out.directive !== 'continue') throw new Error('unreachable');
    expect(steerFired(out.state.steerQueue, 'output-grind')).toBe(true);
    const next = nextSteer(out.state.steerQueue);
    expect(next?.floor).toBe('output-grind');
    // The steer NAMES what happened — the model is told it burned its budget thinking.
    expect(next!.content).toMatch(/output budget/i);
    expect(next!.content).toMatch(/tool/i);
    // OR2: it is a model-visible [System: ...] steer, never a line for the person.
    expect(next!.content.startsWith('[System:')).toBe(true);
    // Nothing was surfaced to the person on rung 1 — the retry is the agent's chance.
    //
    // HL3 (2026-08-15): this used to be spelled `expect(broadcastSpy).not.toHaveBeenCalled()`,
    // and that proxy stopped meaning what the sentence above says once the rung started
    // writing its steer through `persistEngineSteer` — which broadcasts the DURABLE ROW so
    // wordy mode does not become a reload-only view (T9's own finding). The row is
    // `role='system'`: `classifyMessageForDisplay` tiers it `agent-only`, and the dashboard
    // returns null for it outside wordy mode (`Chat.tsx:1960`). So the requirement is
    // restated against what the person can actually see — a toast — and the receipt is
    // asserted to BE a receipt rather than merely tolerated.
    const personFacing = broadcastSpy.mock.calls
      .map((c) => c[0] as { type: string })
      .filter((e) => e.type === 'chat:error');
    expect(personFacing).toEqual([]);
    for (const call of broadcastSpy.mock.calls) {
      const e = call[0] as { type: string; message?: { role: string; content: string } };
      expect(e.type).toBe('chat:message');
      expect(e.message?.role).toBe('system');          // agent-only tier, hidden in regular mode
      expect(e.message?.content).toBe(next!.content);  // and it is the steer, byte for byte
    }
    expect(reArmSpy).not.toHaveBeenCalled();
  });

  it('THE HALF THAT USED TO ESCAPE ENTIRELY — a truncated FRAGMENT takes the same rung', () => {
    // A grind that managed a few words before the budget ran out never reached the empty
    // ladder at all (its guard required empty content), so the engine persisted a
    // mid-sentence fragment as the agent's answer and ended the turn.
    const out = runEmptyResponse(freshState(), ctxFor({
      result: modelResult({ stopReason: 'length', content: 'Okay, so first I should check whether the', toolCalls: [] }),
    }));
    expect(out.directive).toBe('continue');
    if (out.directive !== 'continue') throw new Error('unreachable');
    expect(steerFired(out.state.steerQueue, 'output-grind')).toBe(true);
  });

  it('RUNG 2 — it happens again in the same turn: the EXISTING failure surface, bounded', () => {
    const first = runEmptyResponse(freshState(), ctxFor({
      result: modelResult({ stopReason: 'length', content: '', toolCalls: [] }),
    }));
    if (first.directive !== 'continue') throw new Error('unreachable');
    const second = runEmptyResponse(first.state, ctxFor({
      result: modelResult({ stopReason: 'length', content: '', toolCalls: [] }),
    }));
    expect(second.directive).toBe('exit');
    if (second.directive !== 'exit') throw new Error('unreachable');
    expect(second.reason).toMatch(/grind/i);
    // The turn record says what happened, and the ask is re-armed rather than stranded.
    expect(reArmSpy).toHaveBeenCalledTimes(1);
    // HL3: the person-facing surface is the TOAST, and there is still exactly one of it.
    // Rung 1's durable-row receipt also rides `broadcast` now (agent-only, wordy-only), so
    // this clause selects the toast by kind instead of by position — position was only ever
    // a proxy for "the one thing the person sees".
    const toasts = broadcastSpy.mock.calls
      .map((c) => c[0] as { type: string; code: string; error: string; retryable: boolean })
      .filter((e) => e.type === 'chat:error');
    expect(toasts).toHaveLength(1);
    const toast = toasts[0];
    expect(toast.code).toBe('MODEL_FAILED');
    expect(toast.retryable).toBe(true);
    // BOUNDED: exactly two model calls were spent on the grind, never three.
    expect(second.state.steerQueue.pending).toHaveLength(0);
  });

  it('t239 — a truncation that DID call a tool is NOT run: the same rung sends the model back', () => {
    // This clause used to say the opposite ("0 of the 17 recorded instances made a tool call, so
    // this rung does not claim it") and expect `proceed`, i.e. the cut call RAN. t239's incident
    // is exactly that shape: a deliverable cut mid-sentence, its call already parsed, was sent as if
    // whole. A cut response is not whole whatever it carries; the call does not run.
    const out = runEmptyResponse(freshState(), ctxFor({
      result: modelResult({
        stopReason: 'length', content: 'checking',
        toolCalls: [{ id: 'tc-1', name: 'file_read', arguments: {} } as ToolCall],
      }),
    }));
    expect(out.directive).toBe('continue');
    if (out.directive !== 'continue') throw new Error('unreachable');
    expect(steerFired(out.state.steerQueue, 'output-grind')).toBe(true);
  });

  it('NEGATIVE CONTROL — the plain empty response still takes its OWN ladder, unchanged', () => {
    const out = runEmptyResponse(freshState(), ctxFor({
      result: modelResult({ stopReason: 'end_turn', content: '', toolCalls: [] }),
    }));
    expect(out.directive).toBe('continue');
    if (out.directive !== 'continue') throw new Error('unreachable');
    expect(out.state.retriedEmptyResponse).toBe(true);            // the silent retry, rung 1
    expect(steerFired(out.state.steerQueue, 'output-grind')).toBe(false);
    expect(steerFired(out.state.steerQueue, 'empty-response')).toBe(false);
  });

  it('NEGATIVE CONTROL — a normal answer is untouched', () => {
    const out = runEmptyResponse(freshState(), ctxFor({
      result: modelResult({ stopReason: 'end_turn', content: 'Here is the answer.', toolCalls: [] }),
    }));
    expect(out.directive).toBe('proceed');
  });

  it('the floor is DECLARED in the precedence table, at the head of the loop-health band', () => {
    const spec = STEER_PRECEDENCE.find((f) => f.id === 'output-grind');
    expect(spec).toBeDefined();
    const p = (id: string) => STEER_PRECEDENCE.find((f) => f.id === id)!.priority;
    // LOOP HEALTH — "the turn is going wrong; the user is not owed anything yet" — so it
    // yields to every silence floor…
    expect(p('going-idle-in-progress')).toBeLessThan(spec!.priority);
    // …and outranks the ladder it precedes, which is the whole point: a grind IS a
    // truncation, and diagnosing it as a plain empty response is what cost three full
    // output budgets and a nudge naming the wrong thing.
    expect(spec!.priority).toBeLessThan(p('empty-response'));
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────
// SWEEP CORE-2 item 1 — THE PM IS AN AGENT, AND THIS RUNG IS AGENT-AGNOSTIC.
//
// The owner's binding constraint (2026-08-06): *"This needs to be more of a 'get the agent
// back on track when spinning out' thing like we do with the other agents. Then otherwise,
// let the PM do their work."* The recovery the PM is wired into is THIS ONE — no second
// mechanism was built for her — and the retired per-hour LLM cap that used to stand in for
// it is gone. These clauses pin that she is not excluded, here, beside the rung itself,
// rather than in a second copy of this harness under `tracker/`.
// ────────────────────────────────────────────────────────────────────────────────────────

describe('SWEEP CORE-2 item 1 — the PM inherits the grind rung, driven', () => {
  const pmCtx = (over: Partial<PostCallClassifyContext> = {}): PostCallClassifyContext =>
    ctxFor({ agentId: 'herald', ...over });

  it("a PM validation turn that burns its whole output budget with no tool call is STEERED", () => {
    const out = runEmptyResponse(freshState(), pmCtx({
      result: modelResult({ stopReason: resolveProviderStopReason('length', 0), content: '', toolCalls: [] }),
    }));
    expect(out.directive).toBe('continue');
    if (out.directive !== 'continue') throw new Error('unreachable');
    expect(steerFired(out.state.steerQueue, 'output-grind')).toBe(true);
    const next = nextSteer(out.state.steerQueue);
    expect(next?.floor).toBe('output-grind');
    // OR2 by shape: model-visible, never a line composed for the person.
    expect(next!.content.startsWith('[System:')).toBe(true);
  });

  it('NEGATIVE CONTROL — a PM turn that actually called a validation verb is untouched', () => {
    // t239: a WHOLE response (the provider said tool_calls, not length) runs its call. The
    // control used to pass `length` with the call and expect it to run; a cut call no longer runs
    // (see t239-a-cut-response-never-runs-its-calls.test.ts), so the control is the whole one.
    const out = runEmptyResponse(freshState(), pmCtx({
      result: modelResult({
        stopReason: resolveProviderStopReason('tool_calls', 1),
        toolCalls: [{ id: 'c1', name: 'work_validate', arguments: {} }] as unknown as ToolCall[],
      }),
    }));
    expect(out.directive).toBe('proceed');
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────
// On a phone channel a path is useless to the person: the grind steer's handover phrase
// follows the turn's address, the same clause the long-text hold uses.
// ────────────────────────────────────────────────────────────────────────────────────────

describe('the grind steer hands the file over the way this channel does', () => {
  const address = (channel: 'sms' | 'imessage'): TurnAddress => ({
    kind: 'person', name: 'owner', relation: 'owner', isOwner: true, senderId: '+15550100',
    threadId: null, inboundChannel: channel, boundChannel: channel, inboundContext: null,
    deliveryChannel: channel, routed: true, autoRoutes: true, heldWake: false,
  });

  const steerOn = (addr: TurnAddress, result: PostCallClassifyContext['result']): string => {
    const out = runEmptyResponse(freshState(), ctxFor({
      turnCtx: { startAckSteerRequested: false, engineStartAckDeliveredThisTurn: false, root: null, address: addr },
      result,
    }));
    if (out.directive !== 'continue') throw new Error('unreachable');
    return nextSteer(out.state.steerQueue)!.content;
  };

  it('a cut reply on an SMS turn is told to give a link from share_file', () => {
    const withContent = steerOn(address('sms'), modelResult({
      stopReason: 'length', content: 'Chapter one. '.repeat(310), toolCalls: [],
    }));
    const withToolCall = steerOn(address('sms'), modelResult({
      stopReason: 'length', content: 'checking',
      toolCalls: [{ id: 'tc-1', name: 'file_write', arguments: {} } as ToolCall],
    }));
    for (const content of [withContent, withToolCall]) {
      expect(content).toContain('share_file');
      expect(content).not.toContain('send the path');
    }
  });

  it('a cut reply on an iMessage turn is told to send the file with imessage_send', () => {
    const content = steerOn(address('imessage'), modelResult({
      stopReason: 'length', content: 'Chapter one. '.repeat(310), toolCalls: [],
    }));
    expect(content).toContain('imessage_send');
  });
});
