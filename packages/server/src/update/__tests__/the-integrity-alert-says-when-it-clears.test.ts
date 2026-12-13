// A failed database check that passes again tells the owner once; a passing check with no alert says nothing.
import { describe, it, expect } from 'vitest';
import { emptyState, sendAlert, sendRecovery } from '../../../../../watchdog/src/alert-ledger.js';

const TO = '+12025550100';

describe('the integrity alert says when it clears', () => {
  it('sends the recovery once after a failed check, then nothing on later passing checks', () => {
    const state = emptyState();
    const sent: string[] = [];
    const send = (_to: string, text: string) => { sent.push(text); return true; };

    sendAlert(state, 'db_integrity', TO, 'failed', send, 1_000);
    expect(sendRecovery(state, 'db_integrity', TO, 'passed again', send)).toBe(true);
    expect(sent).toEqual(['failed', 'passed again']);
    expect(state.alertState.db_integrity?.active).toBe(false);

    expect(sendRecovery(state, 'db_integrity', TO, 'passed again', send)).toBe(false);
    expect(sent, 'a second passing check sends nothing').toEqual(['failed', 'passed again']);
  });

  it('sends nothing for a passing check when no alert was ever sent', () => {
    const state = emptyState();
    const sent: string[] = [];
    expect(sendRecovery(state, 'db_integrity', TO, 'passed again', (_to, text) => { sent.push(text); return true; })).toBe(false);
    expect(sent).toEqual([]);
  });
});
