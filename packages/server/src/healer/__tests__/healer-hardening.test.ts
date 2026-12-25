// error-handling-spec Phase 3 — Healer hardening tests.
//
// The collector's cap math, and the backoff ladder driven through the injury door.
// Integration-level testing of compileDiagnosticReport and the cycle-
// message budget is verified via the dev server (the diagnostic
// collectors query many DB columns and seeding them all is more
// apparatus than the spec contract requires).

import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { capItemsByText, type DiagnosticItem } from '../diagnostic.js';
import { onAgentInjured } from '../injury-recovery.js';

function mkItem(
  severity: DiagnosticItem['severity'],
  detailLen: number,
  idx: number,
): DiagnosticItem {
  return {
    severity,
    code: 'TEST',
    title: `Item ${idx}`,
    detail: 'x'.repeat(detailLen),
  };
}

describe('capItemsByText (Dreamer-pattern collector cap)', () => {
  it('passes everything through when under the cap', () => {
    const items = [mkItem('critical', 100, 1), mkItem('warning', 100, 2)];
    const out = capItemsByText(items, 10_000, 'test');
    expect(out.length).toBe(2);
  });

  it('drops low-severity items first when over the cap', () => {
    // 5 critical items (~490 chars total) + 5 info items (~490 chars
    // total). Cap at 500 — keeps critical (sorted first), drops info.
    const items: DiagnosticItem[] = [];
    for (let i = 0; i < 5; i++) items.push(mkItem('critical', 80, i));
    for (let i = 0; i < 5; i++) items.push(mkItem('info', 80, i + 5));
    const out = capItemsByText(items, 500, 'test');
    expect(out.every((it) => it.severity === 'critical')).toBe(true);
    expect(out.length).toBeGreaterThanOrEqual(4);
    expect(out.length).toBeLessThanOrEqual(5);
  });

  it('rendered length stays within the cap budget', () => {
    const items: DiagnosticItem[] = [];
    for (let i = 0; i < 100; i++) items.push(mkItem('warning', 50, i));
    const cap = 1500;
    const out = capItemsByText(items, cap, 'test');
    const rendered = out.reduce((sum, i) => sum + i.title.length + i.detail.length + 12, 0);
    expect(rendered).toBeLessThanOrEqual(cap);
  });

  it('truncates a single oversized item if it alone exceeds the cap (drops it cleanly)', () => {
    // Single huge item — caller intent is "drop it" rather than "truncate text",
    // since the rendering math wouldn't know how. Verify we don't accidentally
    // keep it.
    const items = [mkItem('warning', 5000, 1)];
    const out = capItemsByText(items, 100, 'test');
    expect(out.length).toBe(0);
  });

  it('keeps critical items even when individually large (best effort)', () => {
    // A critical item of 600 chars + warning items of 100 each, cap 800.
    // Critical lands first (sorted by severity); then as many warnings fit.
    const items: DiagnosticItem[] = [
      mkItem('critical', 600, 0),
      mkItem('warning', 100, 1),
      mkItem('warning', 100, 2),
      mkItem('warning', 100, 3),
    ];
    const out = capItemsByText(items, 800, 'test');
    expect(out[0].severity).toBe('critical');
    // Critical takes ~612 chars (600 + title + overhead). Remaining budget
    // ~188 leaves room for 1 warning (~112 chars each).
    expect(out.length).toBeGreaterThanOrEqual(1);
  });
});

describe('the per-agent Healer backoff', () => {
  it('waits 10 minutes, 1 hour, 6 hours, then 24 hours at most', () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('ag', 'Helper', 'error')").run();
    vi.useFakeTimers({ now: 1_000_000_000_000 });

    const waits = [3, 4, 5, 6, 9].map((attempts) => {
      mockDb.current!.prepare('UPDATE agents SET recovery_attempts = ? WHERE id = ?').run(attempts, 'ag');
      mockDb.current!.prepare('DELETE FROM healer_state').run();
      onAgentInjured('ag', 'boom');
      const row = mockDb.current!.prepare("SELECT at_ms FROM healer_state WHERE scope = 'agent_suppression' AND key = 'ag'").get() as { at_ms: number };
      return (row.at_ms - Date.now()) / 60_000;
    });

    expect(waits).toEqual([10, 60, 360, 1440, 1440]);
    vi.clearAllTimers();
    vi.useRealTimers();
    mockDb.current.close();
  });
});
