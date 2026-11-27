// How the picked agent is remembered across a reload: the stored shape and its
// bad-data rules, which agents a restore may land on, and the URL param that wins.

import { describe, it, expect } from 'vitest';

import { AGENT_STATUSES } from '@dojo/shared';
import type { AgentStatus } from '@dojo/shared';
import {
  ACTIVE_AGENT_STORAGE_KEY,
  ACTIVE_AGENT_URL_PARAM,
  parseRemembered,
  serializeRemembered,
  agentParamOf,
  withAgentParam,
  isRestorable,
  restoreCandidate,
} from '../../../dashboard/src/lib/active-agent-memory.js';

describe('the remembered agent', () => {
  it('round-trips id, name and hue through the store', () => {
    const raw = serializeRemembered({ id: 'agent-7', name: 'Scout', hue: 202 });
    expect(parseRemembered(raw)).toEqual({ id: 'agent-7', name: 'Scout', hue: 202 });
  });

  it('survives an agent with no chosen colour (hue is optional, not zero)', () => {
    const raw = serializeRemembered({ id: 'agent-7', name: 'Scout' });
    const back = parseRemembered(raw);
    expect(back?.id).toBe('agent-7');
    expect(back?.hue).toBeUndefined();
  });

  // Runs during the first render, so unreadable stored data must read as no selection, never throw.
  it.each([
    ['nothing stored', null],
    ['empty string', ''],
    ['not JSON at all', '{oops'],
    ['JSON that is not an object', '"agent-7"'],
    ['an object with no id', '{"name":"Scout"}'],
    ['an object whose id is not a string', '{"id":42,"name":"Scout"}'],
    ['an object whose id is empty', '{"id":"","name":"Scout"}'],
    ['null', 'null'],
  ])('reads %s as no selection rather than throwing', (_label, raw) => {
    expect(() => parseRemembered(raw)).not.toThrow();
    expect(parseRemembered(raw)).toBeNull();
  });

  it('drops a name or hue of the wrong type instead of trusting them', () => {
    expect(parseRemembered('{"id":"a1","name":7,"hue":"blue"}')).toEqual({ id: 'a1', name: '', hue: undefined });
  });

  it('keys the store under one name that only the memory module spells', () => {
    expect(ACTIVE_AGENT_STORAGE_KEY).toBe('dojo_active_agent');
  });
});

describe('what a restore is allowed to land on', () => {
  const agent = (status: AgentStatus, agentType = 'standard') =>
    ({ status, agentType }) as Parameters<typeof isRestorable>[0];

  // A restore may not land on an agent that has ended.
  it('refuses an agent that has ended', () => {
    expect(isRestorable(agent('terminated'))).toBe(false);
  });

  it('refuses an archived agent, whatever its status says', () => {
    expect(isRestorable(agent('idle', 'archived'))).toBe(false);
  });

  it('refuses nothing at all (a 404 from the server is not a selection)', () => {
    expect(isRestorable(null)).toBe(false);
    expect(isRestorable(undefined)).toBe(false);
  });

  it('accepts every other live status the platform can hold', () => {
    const live = AGENT_STATUSES.filter((s) => s !== 'terminated');
    expect(live.length).toBeGreaterThan(3);
    for (const s of live) expect(isRestorable(agent(s))).toBe(true);
  });

  // Answers yes or no for every status the platform declares.
  it('has an answer for every status the platform declares', () => {
    for (const s of AGENT_STATUSES) expect(typeof isRestorable(agent(s))).toBe('boolean');
  });
});

describe('the url carries the agent, and outranks the store', () => {
  it('names the param `agent`', () => {
    expect(ACTIVE_AGENT_URL_PARAM).toBe('agent');
  });

  it('reads the id out of a query string, blank or absent being no id', () => {
    expect(agentParamOf('?agent=a1')).toBe('a1');
    expect(agentParamOf('?tab=voice&agent=a1&section=x')).toBe('a1');
    expect(agentParamOf('?agent=')).toBeNull();
    expect(agentParamOf('?agent=%20')).toBeNull();
    expect(agentParamOf('?tab=voice')).toBeNull();
    expect(agentParamOf('')).toBeNull();
  });

  it('writes the id in WITHOUT trampling the params other pages own', () => {
    expect(withAgentParam('?tab=voice&section=wake', 'a1')).toBe('?tab=voice&section=wake&agent=a1');
    expect(withAgentParam('?agent=old&tab=voice', 'new')).toBe('?agent=new&tab=voice');
  });

  it('takes the id back out and leaves no naked question mark behind', () => {
    expect(withAgentParam('?agent=a1', null)).toBe('');
    expect(withAgentParam('?tab=voice&agent=a1', null)).toBe('?tab=voice');
    expect(withAgentParam('', null)).toBe('');
  });

  const stored = { id: 'stored-1', name: 'Scout', hue: 202 };

  it('prefers the url when the two disagree', () => {
    expect(restoreCandidate('?agent=from-url', stored)).toEqual({ id: 'from-url', name: '' });
  });

  it('keeps the stored name and hue when the url names the SAME agent', () => {
    expect(restoreCandidate('?agent=stored-1', stored)).toEqual(stored);
  });

  it('falls through to the store when the url says nothing — absence is not a signal', () => {
    expect(restoreCandidate('?tab=voice', stored)).toEqual(stored);
    expect(restoreCandidate('', stored)).toEqual(stored);
  });

  it('is no selection when neither has one', () => {
    expect(restoreCandidate('?tab=voice', null)).toBeNull();
  });
});
