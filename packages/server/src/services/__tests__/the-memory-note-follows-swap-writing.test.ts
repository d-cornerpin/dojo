// The low-memory note through the doors that use it: the scheduler's re-check every 30 seconds and a real spawn.
// macOS's pressure level and `vm_stat` are stand-ins; the made shortage is rebuilt from the figures read on a 16 GB Mac.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: vi.fn() }));
const h = vi.hoisted(() => ({ texts: [] as string[], frames: [] as string[], level: '1', swapMb: 0, totalMb: 16384 }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: { type: string }) => { h.frames.push(e.type); }, stampPersistedRow: (e: unknown) => e }));
vi.mock('../imessage-bridge.js', () => ({ sendAlert: async (t: string) => { h.texts.push(t); } }));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()), isPrimaryAgent: (id: string) => id === 'main', getPrimaryAgentId: () => 'main',
}));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  const run = (cmd: string): string => cmd === 'vm_stat' ? `Mach Virtual Memory Statistics: (page size of 16384 bytes)\nSwapins: 9.\nSwapouts: ${Math.round(h.swapMb * 64)}.\n`
    : cmd === '/usr/sbin/sysctl' ? `${h.level}\n` : '';
  return { ...real, default: { ...real, execSync: run, execFileSync: run }, execSync: run, execFileSync: run };
});
vi.mock('node:os', async (orig) => {
  const real = await orig<typeof import('node:os')>(); const totalmem = () => h.totalMb * 1048576;
  return { ...real, default: { ...real, totalmem }, totalmem };
});

import { runMigrations } from '../../db/migrations.js';
import { spawnAgent } from '../../agent/spawner.js';
import { kickMemoryRecheck, backgroundChecksSettled } from '../../scheduler/background-checks.js';
import { standingOwnerNotices } from '../../healer/owner-notice-kinds.js';

vi.setConfig({ testTimeout: 60_000 });
const card = (): string => standingOwnerNotices().map((c) => c.words).join();
const WRITING = /^Your Mac is short of memory and is writing it to disk/;
/** One scheduler tick, `seconds` after the one before, with this much more written to swap. */
const tick = async (seconds = 30, wroteMb = 0): Promise<string> => {
  vi.advanceTimersByTime(seconds * 1000); h.swapMb += wroteMb;
  kickMemoryRecheck(); await backgroundChecksSettled();
  return card();
};
const ticks = async (n: number, wroteMb = 0): Promise<string> => { for (let i = 1; i < n; i++) await tick(30, wroteMb); return tick(30, wroteMb); };
const helperOf = (parentId: string) => spawnAgent({ parentId, name: `Helper of ${parentId}`, systemPrompt: 'Sort files.' });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
  const d = mockDb.current = new Database(':memory:'); runMigrations(d);
  d.prepare("INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('cloud', 'Cloud', 'anthropic', 'api_key', 1)").run();
  d.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'cloud', 'M', 'm', '["chat","tools"]', 128000, 1)`).run();
  d.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('main', 'Main', 'm', 'idle', '{}')").run();
  d.prepare(`INSERT INTO agents (id, name, model_id, status, config, permissions) VALUES ('sub', 'Sub', 'm', 'idle', '{}', '{"can_spawn_agents":true}')`).run();
  Object.assign(h, { level: '1', swapMb: 3878, totalMb: 16384 });
  await tick(); h.level = '2'; h.texts.length = h.frames.length = 0;
});
afterEach(() => { vi.useRealTimers(); mockDb.current!.close(); });

describe('the low-memory note follows what the Mac is doing', () => {
  it('a Mac that rests at warning, with swap used but none written, is told nothing and refuses no helper', async () => {
    expect(await ticks(20)).toBe('');
    await expect(helperOf('sub')).resolves.toBeDefined();
    expect(h.frames).not.toContain('chat:error');
  });

  // Seconds of the readings: warning at 166; from 190 to 286 swap grew by 2,829 MB, in bursts one after each 8-second step.
  const wroteBy = (second: number): number => Math.min(12, Math.max(0, Math.floor((second - 190) / 8) + 1)) * 2829 / 12;
  it.each([[0, 16384], [7, 16384], [15, 16384], [22, 16384], [29, 16384], [15, 65536]])(
    'the made shortage shows the note within 70 seconds of the first write, no text (first look %i s after the warning, a Mac of %i MB)', async (phase, totalMb) => {
      h.totalMb = totalMb;
      let shownAt = 0;
      for (let s = 166 + phase; s <= 286 && !shownAt; s += 30) {
        h.swapMb = 3878 + wroteBy(s);
        if (await tick()) shownAt = s;
      }
      expect(shownAt).toBeGreaterThan(190); expect(shownAt).toBeLessThanOrEqual(260);
      expect(card()).toMatch(WRITING); expect(h.texts).toEqual([]);
      h.level = '1'; expect(await tick()).toBe('');
    });

  it('one burst under the line in a minute is no shortage', async () => {
    await tick(); await tick(30, 900);
    expect(await ticks(4)).toBe('');
  });

  it('while swap is written fast another agent makes no helper; the main agent makes one, with a warning', async () => {
    await tick(); expect(await ticks(2, 900)).toMatch(WRITING);
    await expect(helperOf('sub')).rejects.toThrow('Spawn denied: the Mac is short of memory and is writing it to disk. Do the work yourself, or try again later.');
    expect((await helperOf('main')).warnings.join()).toContain('writing it to disk');
    expect(h.texts).toEqual([]);
  });

  it('at warning the note stays until swap has been quiet for five minutes', async () => {
    await tick(); await ticks(2, 900);
    expect(await ticks(9)).toMatch(WRITING);
    expect(await ticks(3)).toBe('');
    await expect(helperOf('sub')).resolves.toBeDefined();
  });

  it('critical, with no agent made, texts once and takes over the card; back at warning with swap written the note returns without a text', async () => {
    await tick(); await ticks(2, 900);
    h.level = '4'; expect(await ticks(3, 900)).toMatch(/critically short of memory/);
    expect(h.texts).toHaveLength(1);
    h.level = '2'; expect(await tick(30, 900)).toMatch(WRITING);
    h.level = '4'; await tick(); expect(h.texts).toHaveLength(1);
    h.level = '1'; expect(await tick()).toBe('');
    h.level = '4'; await tick(); expect(h.texts).toHaveLength(2);
  });
});
