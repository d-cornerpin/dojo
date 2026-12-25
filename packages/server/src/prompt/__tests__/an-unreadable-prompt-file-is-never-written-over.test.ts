// A soul or profile file that is there but cannot be read is not an absent one: nothing writes over it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { HOME } = vi.hoisted(() => ({
  HOME: `${(process.env.DOJO_TEST_HOME_ROOT || require('node:os').tmpdir())}/dojo-unreadable-prompt-${process.pid}`,
}));
vi.mock('../../home.js', () => ({
  homeDir: (): string => HOME,
  dojoDir: (...s: string[]): string => `${HOME}/.dojo/${s.join('/')}`,
}));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return { createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }), setLogBroadcast: noop, readLogEntries: () => [] };
});

import { readSoulFile, type AgentSoulFile } from '../assembler.js';
import { writeOobeSoul } from '../soul-rerun.js';
import { userProfileIsEngineSeeded } from '../user-profile.js';

const file = (name: string): string => path.join(HOME, '.dojo', 'prompts', name);
const SOUL: AgentSoulFile = { file: 'SOUL.md', fallback: 'the factory text' };

/** Write-only: the read fails while a write would still land. */
function unreadable(name: string): void {
  fs.writeFileSync(file(name), 'the words a person wrote');
  fs.chmodSync(file(name), 0o200);
}
function stored(name: string): string {
  fs.chmodSync(file(name), 0o600);
  return fs.readFileSync(file(name), 'utf-8');
}

beforeEach(() => fs.mkdirSync(path.join(HOME, '.dojo', 'prompts'), { recursive: true }));
afterEach(() => fs.rmSync(HOME, { recursive: true, force: true }));

describe('an unreadable prompt file is never written over', () => {
  it('a read for the prompt answers the default and leaves the file', () => {
    unreadable('SOUL.md');
    expect(readSoulFile(SOUL)).toBe('the factory text');
    expect(stored('SOUL.md')).toBe('the words a person wrote');
  });

  it('a setup rerun fails instead of composing over it', () => {
    unreadable('SOUL.md');
    expect(() => writeOobeSoul({ communicationStyle: 'formal' }, true)).toThrow();
    expect(stored('SOUL.md')).toBe('the words a person wrote');
  });

  it('setup does not take an unreadable profile for the engine seed', () => {
    unreadable('USER.md');
    expect(userProfileIsEngineSeeded()).toBe(false);
  });
});
