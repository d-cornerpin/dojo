// The watchdog route serves an alert as its message plus its own parseable `at`, nulling what is
// only half there. The client's formatter renders these without "Invalid Date" and answers "Never".

import { describe, it, expect, beforeEach, vi } from 'vitest';
import realOs from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

// This constant and the mock below must build the same folder from the same two parts.
const HOME_DIR_NAME = 'dojo-t14-health-truth';

// Home resolves in exactly one place (`src/home.ts`), so this mock is the whole redirect.
vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-t14-health-truth');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const HOME = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), HOME_DIR_NAME);
const STATE = path.join(HOME, '.dojo', 'watchdog-state.json');

import { servicesRouter } from '../routes/services.js';
// The client's own formatter, imported, not re-implemented.
import { formatTimestamp, parseUtc } from '../../../../dashboard/src/lib/dates.js';
import { FXID } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

const ALERT_TEXT = `${FXID.n4} has been working for 47 minutes with no tool call`;

function writeState(state: unknown): void {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(state));
}

async function watchdogPayload(): Promise<Record<string, unknown>> {
  const res = await servicesRouter.request('/watchdog');
  const body = await res.json() as { ok: boolean; data: Record<string, unknown> };
  expect(body.ok, 'the route answered').toBe(true);
  return body.data;
}

beforeEach(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
});

// Through the real route and formatter: both alert facts survive, and missing ones read as null.

describe('the watchdog alert reaches the page as an alert AND an instant', () => {
  it('RED→GREEN: an alert on the wire carries both its message and a parseable `at`', async () => {
    const at = new Date(Date.now() - 3 * 60_000).toISOString();
    writeState({ lastHeartbeat: new Date().toISOString(), lastAlert: { message: ALERT_TEXT, at } });

    const data = await watchdogPayload();
    const alert = data.lastAlert as { message: string; at: string } | null;

    expect(alert, 'the alert survives the route').not.toBeNull();
    expect(alert!.message, 'the alert says what happened').toBe(ALERT_TEXT);
    expect(alert!.at, 'the alert says WHEN — the fact the route used to drop').toBe(at);
    expect(Number.isFinite(parseUtc(alert!.at)?.getTime() ?? NaN), '`at` is parseable').toBe(true);
  });

  it('RED→GREEN: the rendered row shows the message and a real time, never "Invalid Date"', async () => {
    const at = new Date(Date.now() - 3 * 60_000).toISOString();
    writeState({ lastHeartbeat: new Date().toISOString(), lastAlert: { message: ALERT_TEXT, at } });

    const alert = (await watchdogPayload()).lastAlert as { message: string; at: string };
    // Exactly what the card renders: the message verbatim, the instant through the formatter.
    const rendered = `${alert.message} · ${formatTimestamp(alert.at)}`;

    expect(rendered).not.toContain('Invalid Date');
    expect(rendered).toContain(ALERT_TEXT);
    expect(rendered).toContain('3m ago');
  });

  it('no alert yet → the field is null and the card says nothing happened', async () => {
    writeState({ lastHeartbeat: new Date().toISOString() });
    const data = await watchdogPayload();
    expect(data.lastAlert).toBeNull();
    expect(formatTimestamp(null)).toBe('Never');
  });

  it('a garbled state file cannot fabricate an alert (the route keeps its tolerate-and-null arm)', async () => {
    writeState({ lastHeartbeat: 42, lastAlert: { message: ALERT_TEXT } });   // no `at`
    const data = await watchdogPayload();
    expect(data.lastHeartbeat, 'a non-string heartbeat is refused').toBeNull();
    expect(data.lastAlert, 'half an alert is no alert — both facts or neither').toBeNull();
    expect(data.running, 'no heartbeat means not running, which is the truthful state').toBe(false);
  });

  it('no state file at all → running:false, both fields null (watchdog never reported in)', async () => {
    const data = await watchdogPayload();
    expect(data).toEqual({ running: false, lastHeartbeat: null, lastAlert: null });
  });
});

// formatTimestamp matches the shipped reference on every branch, and guards values it cannot parse.

describe('formatTimestamp is one function, and it refuses what it cannot parse', () => {
  // Reference copy of the shipped formatter; the real one is compared against it value for value.
  const ORIGINAL = (ts: string | null): string => {
    if (!ts) return 'Never';
    const d = parseUtc(ts);
    if (!d) return 'Never';
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    return d.toLocaleDateString();
  };

  it('byte-identical to the two copies it replaced, across every branch and both wire shapes', () => {
    const ages = [0, 30_000, 59_000, 60_000, 5 * 60_000, 59 * 60_000, 60 * 60_000,
      3 * 3600_000, 23 * 3600_000, 24 * 3600_000, 5 * 86_400_000, 400 * 86_400_000];
    for (const age of ages) {
      const iso = new Date(Date.now() - age).toISOString();
      const sqlite = iso.slice(0, 19).replace('T', ' ');                       // Z-less SQLite text
      for (const shape of [iso, sqlite]) {
        expect(formatTimestamp(shape), `age ${age} shape ${shape}`).toBe(ORIGINAL(shape));
      }
    }
    expect(formatTimestamp(null)).toBe(ORIGINAL(null));
    expect(formatTimestamp('')).toBe(ORIGINAL(''));
  });

  it('THE ONE DELIBERATE CHANGE: an unparseable value reads "Never", not "Invalid Date"', () => {
    expect(ORIGINAL(ALERT_TEXT), 'what the shipped copies did').toBe('Invalid Date');
    expect(formatTimestamp(ALERT_TEXT), 'what one guarded formatter does').toBe('Never');
  });
});
