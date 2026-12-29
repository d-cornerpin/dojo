// The mouse and keyboard results say what happened, over a stand-in for the input program: nothing touches the desktop.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../screen-share/work.js', () => ({ actingOnScreen: () => undefined, scriptShowsOnScreen: () => false }));

import { mouseClick, mouseMove, keyboardType, inputPermission } from '../system-control.js';

const BIN = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-in-input-'));
const SENT = path.join(BIN, 'sent');
const sent = (): string => (fs.existsSync(SENT) ? fs.readFileSync(SENT, 'utf8') : '');

beforeAll(() => {
  // MODE=denied is the real program without its permission: a warning, and exit 0.
  fs.writeFileSync(path.join(BIN, 'cliclick'), `#!/bin/sh
case "$MODE" in
  denied) echo 'WARNING: Accessibility privileges not enabled. Many actions may not work.' >&2 ;;
  cut) exit 1 ;;
  cut-at-the-key) case "$1" in t:*) echo "$1" >> "${SENT}" ;; *) exit 1 ;; esac ;;
  slow) sleep 10.5; echo "$*" >> "${SENT}" ;;
  *) echo "$*" >> "${SENT}" ;;
esac
`, { mode: 0o755 });
});
beforeEach(() => {
  fs.rmSync(SENT, { force: true });
  vi.stubEnv('MODE', 'ok');
  // No Homebrew directory: the real program cannot be reached from here.
  vi.stubEnv('PATH', `${BIN}:/usr/bin:/bin`);
});
afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(BIN, { recursive: true, force: true }); });

describe('the mouse and keyboard tools without the permission', () => {
  it('say so, though the program exits 0', async () => {
    vi.stubEnv('MODE', 'denied');
    for (const answer of [
      await mouseClick('a', { x: 1, y: 2 }),
      await mouseMove('a', { x: 1, y: 2 }),
      await keyboardType('a', { text: 'hello' }),
      await keyboardType('a', { key_combo: 'return' }),
    ]) expect(answer).toMatch(/^Error:[\s\S]*Accessibility privileges not enabled/);
    expect(await inputPermission(process.env.PATH!)).toBe('denied');
  });

  it('and the setup check says granted when the program is quiet', async () => {
    expect(await inputPermission(process.env.PATH!)).toBe('granted');
  });
});

describe('typing', () => {
  it('sends the text before the key, and says both', async () => {
    expect(await keyboardType('a', { text: 'hello', key_combo: 'return' })).toBe('Typed 5 characters. Key combo pressed: return');
    expect(sent()).toBe('t:hello\nkp:return\n');
  });

  it('sends nothing when the key is unknown', async () => {
    expect(await keyboardType('a', { text: 'hello', key_combo: 'nonsense' })).toBe('Error: Unknown key combo: nonsense');
    expect(sent()).toBe('');
  });

  it('that broke off may have typed part of the text', async () => {
    vi.stubEnv('MODE', 'cut');
    expect(await keyboardType('a', { text: 'hello' })).toMatch(/^Error:[\s\S]*Some of the text may have been typed\. Look at the field before typing again\./);
    expect(await keyboardType('a', { key_combo: 'return' })).not.toContain('typed');
  });

  it('whose key failed says the text was typed', async () => {
    vi.stubEnv('MODE', 'cut-at-the-key');
    expect(await keyboardType('a', { text: 'hello', key_combo: 'return' })).toMatch(/^Error:[\s\S]*Typed 5 characters\. Do not type the text again\./);
  });

  it('a long text has longer than a short one to be typed', async () => {
    vi.stubEnv('MODE', 'slow');
    const text = 'z'.repeat(200);
    expect(await keyboardType('a', { text })).toBe('Typed 200 characters.');
  }, 30_000);
});
