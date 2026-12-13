// The Healer's held changes are one card under the orb: how many wait for the owner's OK, in the action class, until
// the last one is decided or he closes it; a decision never revives a card he closed.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
const presence = vi.hoisted(() => ({ away: false }));
vi.mock('../../services/presence.js', () => ({ getPresence: () => (presence.away ? 'away' : 'in_dojo'), isImessageEnabled: () => presence.away }));
const texts = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock('../../services/imessage-bridge.js', () => ({
  getDefaultSender: () => 'owner-number',
  sendIMessage: async (_to: string, text: string) => { texts.sent.push(text); return true; },
}));
vi.mock('../../agent/dojo-voice.js', () => ({ tellAgentWhatDojoSent: () => undefined }));
const ran = vi.hoisted(() => ({ calls: [] as Array<{ name: string; arguments: unknown }> }));
vi.mock('../../agent/tools/index.js', () => ({
  executeTool: async (_a: string, tc: { id: string; name: string; arguments: unknown }) => {
    ran.calls.push({ name: tc.name, arguments: tc.arguments });
    return { kind: 'applied', value: { toolCallId: tc.id, name: tc.name, content: 'done', isError: false } };
  },
}));
vi.mock('../../agent/a2a-notice.js', () => ({ deliverA2ANotice: async () => ({ delivered: true }) }));

const { runMigrations } = await import('../../db/migrations.js');
const { freshDoneDb, doneDb } = await import('../../work/done/__tests__/helpers/done-db.js');
const { tellOwnerHealerAsks, dismissOwnerNotice } = await import('../owner-notices.js');
const { servedOwnerNotices } = await import('../owner-notice-kinds.js');
const { fileHealerApprovalProposal } = await import('../approval-routing.js');
const { resolveHealerProposal } = await import('../../gateway/routes/healer.js');
const { sweepStaleApprovals } = await import('../../agent/destructive-gate.js');

beforeEach(() => {
  freshDoneDb();
  runMigrations();
  presence.away = false;
  texts.sent = [];
  ran.calls = [];
});

const fileProposal = (id: string): void => {
  doneDb().prepare(`INSERT INTO healer_proposals (id, category, severity, title, description, proposed_fix, status)
    VALUES (?, 'cleanup', 'warning', ?, 'a held change', 'the fix', 'pending')`).run(id, `change ${id}`);
};
const decide = (id: string, status: string): void => {
  doneDb().prepare('UPDATE healer_proposals SET status = ? WHERE id = ?').run(status, id);
};

describe('the Healer\'s waiting changes show as one card', () => {
  it('one waiting change is one card, in the singular', () => {
    fileProposal('p-1');
    tellOwnerHealerAsks(true);
    const cards = servedOwnerNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0].cardKey).toBe('healerask');
    expect(cards[0].words).toContain('a change');
    expect(cards[0].words).not.toContain('changes');
  });

  it('a second waiting change stays one card, in the plural', () => {
    fileProposal('p-1');
    fileProposal('p-2');
    tellOwnerHealerAsks(true);
    const cards = servedOwnerNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0].cardKey).toBe('healerask');
    expect(cards[0].words).toContain('2 changes');
  });

  it('one decided change updates the card back to the singular', () => {
    fileProposal('p-1');
    fileProposal('p-2');
    tellOwnerHealerAsks(true);
    decide('p-1', 'approved');
    tellOwnerHealerAsks(false);
    const cards = servedOwnerNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0].words).toContain('a change');
  });

  it('the last change decided takes the card away', () => {
    fileProposal('p-1');
    tellOwnerHealerAsks(true);
    decide('p-1', 'approved');
    tellOwnerHealerAsks(false);
    expect(servedOwnerNotices()).toEqual([]);
  });

  it('a card he closed stays closed until a filing brings it back', () => {
    fileProposal('p-1');
    fileProposal('p-2');
    tellOwnerHealerAsks(true);
    decide('p-1', 'approved');
    tellOwnerHealerAsks(false);
    dismissOwnerNotice('healerask');
    tellOwnerHealerAsks(false);
    expect(servedOwnerNotices()).toEqual([]);
    fileProposal('p-3');
    tellOwnerHealerAsks(true);
    expect(servedOwnerNotices().map((c) => c.cardKey)).toEqual(['healerask']);
  });

  it('a filing with the same words brings back a card he closed', () => {
    fileProposal('p-1');
    tellOwnerHealerAsks(true);
    dismissOwnerNotice('healerask');
    decide('p-1', 'auto_resolved');
    fileProposal('p-2');
    tellOwnerHealerAsks(true);
    const cards = servedOwnerNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0].cardKey).toBe('healerask');
    expect(cards[0].words).toContain('a change');
  });

  it('a change resolved outside the owner is off the card without a call', () => {
    fileProposal('p-1');
    tellOwnerHealerAsks(true);
    expect(servedOwnerNotices()).toHaveLength(1);
    decide('p-1', 'auto_resolved');
    expect(servedOwnerNotices()).toEqual([]);
  });

  it('a texted change that expires unanswered is counted off the card', async () => {
    fileProposal('p-1');
    fileProposal('p-2');
    doneDb().prepare("UPDATE healer_proposals SET surface = 'imessage', created_at = datetime('now', '-2 hours') WHERE id = 'p-2'").run();
    tellOwnerHealerAsks(true);
    expect(servedOwnerNotices()[0].words).toContain('2 changes');
    await sweepStaleApprovals();
    const cards = servedOwnerNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0].cardKey).toBe('healerask');
    expect(cards[0].words).toContain('a change');
  });

  it('a decision with no standing card creates none', () => {
    fileProposal('p-1');
    tellOwnerHealerAsks(false);
    expect(servedOwnerNotices()).toEqual([]);
  });

  // The same card through the product's real entry points: a held call filed, a decision made.
  const hold = () => fileHealerApprovalProposal({
    agentId: 'a1', agentName: 'Kite', toolName: 'exec', signature: 's1', kind: 'exec',
    heldDirectDestructiveCall: true, argsJson: '{"argv":["rm","-rf","/tmp/x"]}',
  });

  it('a held change filed through approval routing shows the card', async () => {
    const held = await hold();
    expect(held.queued).toBe(true);
    const cards = servedOwnerNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0].cardKey).toBe('healerask');
    expect(cards[0].words).toContain('a change');
  });

  it('a second filing counts both under the same card', async () => {
    await hold();
    await hold();
    const cards = servedOwnerNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0].cardKey).toBe('healerask');
    expect(cards[0].words).toContain('2 changes');
  });

  it('approving one of two waiting changes leaves the card in the singular', async () => {
    const a = await hold();
    const b = await hold();
    expect(resolveHealerProposal({ id: b.proposalId, action: 'approve' }).ok).toBe(true);
    await vi.waitFor(() => expect(ran.calls).toHaveLength(1));
    const cards = servedOwnerNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0].words).toContain('a change');
  });

  it('denying the last waiting change through the route takes the card away', async () => {
    const a = await hold();
    const b = await hold();
    expect(resolveHealerProposal({ id: a.proposalId, action: 'deny' }).ok).toBe(true);
    expect(resolveHealerProposal({ id: b.proposalId, action: 'deny' }).ok).toBe(true);
    expect(servedOwnerNotices()).toEqual([]);
  });

  it('a card he closed stays closed through decisions, and a filing brings it back', async () => {
    const a = await hold();
    const b = await hold();
    expect(resolveHealerProposal({ id: b.proposalId, action: 'approve' }).ok).toBe(true);
    dismissOwnerNotice('healerask');
    expect(resolveHealerProposal({ id: a.proposalId, action: 'deny' }).ok).toBe(true);
    expect(servedOwnerNotices()).toEqual([]);
    await hold();
    expect(servedOwnerNotices().map((c) => c.cardKey)).toEqual(['healerask']);
  });
});
