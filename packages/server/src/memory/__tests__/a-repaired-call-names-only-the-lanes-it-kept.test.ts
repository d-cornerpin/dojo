// A call repaired at the provider boundary drops lanes; its scaffolding note must then name only what is left.
import { describe, it, expect } from 'vitest';
import { repairAssembly, type ValidatedMessage } from '../assembly-validation.js';
import { renderScaffoldingAck } from '../lanes.js';
import { tagMessageLane, collectMessageLaneIds, messageLaneOf } from '../message-lane-tag.js';

const user = (c: string): ValidatedMessage => ({ role: 'user', content: c });
const asst = (c: string): ValidatedMessage => ({ role: 'assistant', content: c });

function assembly(withSummaries: boolean): ValidatedMessage[] {
  const lanes = withSummaries ? ['lane.briefing', 'lane.summaries'] : ['lane.briefing'];
  return [
    user('an opening no lane owns'),
    tagMessageLane(user('briefing '.repeat(2_000)), 'lane.briefing'),
    ...(withSummaries ? [tagMessageLane(user('an earlier summary'), 'lane.summaries')] : []),
    tagMessageLane(asst(renderScaffoldingAck(lanes)!), 'lane.scaffolding-ack'),
    tagMessageLane(user('the live question'), 'lane.fresh-tail'),
  ];
}

const repair = (messages: ValidatedMessage[]) =>
  repairAssembly(messages, { budgetTokens: 500, laneIds: collectMessageLaneIds(messages) });

describe('a repaired call names only the lanes it kept', () => {
  it('rewrites the note without the dropped briefing, keeping its lane', () => {
    const r = repair(assembly(true));
    expect(r.droppedLaneIds).toEqual(['lane.briefing']);
    const ack = r.messages.find((m) => messageLaneOf(m) === 'lane.scaffolding-ack');
    expect(ack?.content).toBe(renderScaffoldingAck(['lane.summaries', 'lane.fresh-tail']));
    expect(String(ack?.content)).not.toContain('briefing');
    expect(r.after.ok).toBe(true);
  });

  it('removes the note when no section it names is left', () => {
    const r = repair(assembly(false));
    expect(r.droppedLaneIds).toEqual(['lane.briefing']);
    expect(r.messages.some((m) => messageLaneOf(m) === 'lane.scaffolding-ack')).toBe(false);
    expect(r.messages.map((m) => m.content)).toEqual(['an opening no lane owns', 'the live question']);
  });
});
