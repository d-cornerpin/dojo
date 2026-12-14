// The Access panel's preview: for one action of a helper it answers what the engine would do by the saved settings
// (run it, refuse it with the engine's reason, or hold it for approval). It runs, audits and holds nothing.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { Hono } from 'hono';
import { scratchDojo, MAIN, HELPER } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// A null scope gives the helper the default scope: files under /tmp and a short list of commands.
await scratchDojo('access-preview', {}, null);
const { getDb } = await import('../../db/connection.js');
const { accessRouter } = await import('../routes/access.js');
const app = new Hono().route('/api/access', accessRouter);

const FILE = `/tmp/dojo-access-preview-${process.pid}.txt`;
type Answer = { ok: boolean; data?: { outcome: string; reason: string | null }; error?: string };
const tryIt = async (agentId: string, body: unknown): Promise<{ status: number; json: Answer }> => {
  const res = await app.request(`/api/access/try/${agentId}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() as Answer };
};
const rows = (table: string): number => (getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
let audits = 0;
let holds = 0;

beforeAll(() => { fs.writeFileSync(FILE, 'hello\n'); audits = rows('audit_log'); holds = rows('destructive_approvals'); });
afterAll(() => { fs.rmSync(FILE, { force: true }); });
// Whatever was asked, nothing was audited and no approval was filed.
afterEach(() => { expect(rows('audit_log')).toBe(audits); expect(rows('destructive_approvals')).toBe(holds); });

describe('the Access panel previews a helper\'s action', () => {
  it('a read outside its folders would be refused, with the engine\'s short reason', async () => {
    const { status, json } = await tryIt(HELPER, { action: 'read', target: '/etc/hosts' });
    expect(status).toBe(200);
    expect(json.data?.outcome).toBe('refused');
    expect(json.data?.reason).toContain('/etc/hosts');
    expect(json.data?.reason).not.toContain('Instead, you should');
  });

  it('a read inside its folders would run', async () => {
    expect((await tryIt(HELPER, { action: 'read', target: FILE })).json).toEqual({ ok: true, data: { outcome: 'runs', reason: null } });
  });

  it('a write inside its folders would run', async () => {
    expect((await tryIt(HELPER, { action: 'write', target: FILE })).json).toEqual({ ok: true, data: { outcome: 'runs', reason: null } });
  });

  it('a write outside its folders would be refused', async () => {
    const { json } = await tryIt(HELPER, { action: 'write', target: '/etc/dojo-access-preview.txt' });
    expect(json.data?.outcome).toBe('refused');
    expect(json.data?.reason).toContain('file_write');
    expect(json.data?.reason).toContain('/etc/dojo-access-preview.txt');
  });

  it('a web address typed without https:// is completed and checked as a network address', async () => {
    const { json } = await tryIt(HELPER, { action: 'web', target: '127.0.0.1:3001' });
    expect(json.data?.outcome).toBe('refused');
    expect(json.data?.reason).toContain('https://127.0.0.1:3001');
    expect(json.data?.reason).toContain('public internet addresses');
  });

  it('a destructive command it is allowed to run would wait for approval', async () => {
    expect((await tryIt(HELPER, { action: 'run', target: 'git reset --hard' })).json)
      .toEqual({ ok: true, data: { outcome: 'held', reason: 'would wait for approval before it runs' } });
  });

  it.each(['rm /tmp/x', 'sudo ls'])('the command "%s" is not on its list and would be refused', async (command) => {
    expect((await tryIt(HELPER, { action: 'run', target: command })).json.data?.outcome).toBe('refused');
  });

  it('the main agent is not limited, so there is nothing to preview', async () => {
    const { status, json } = await tryIt(MAIN, { action: 'read', target: '/etc/hosts' });
    expect(status).toBe(400);
    expect(json).toEqual({ ok: false, error: 'the main agent is not limited' });
  });

  it('an id that names no agent answers 404', async () => {
    const { status, json } = await tryIt('agent-nobody', { action: 'read', target: '/etc/hosts' });
    expect(status).toBe(404);
    expect(json).toEqual({ ok: false, error: 'no such agent' });
  });

  it('an action it does not know answers 400', async () => {
    const { status, json } = await tryIt(HELPER, { action: 'delete', target: '/tmp/x' });
    expect(status).toBe(400);
    expect(json).toEqual({ ok: false, error: 'action must be read, write, run or web, with a target' });
  });
});
