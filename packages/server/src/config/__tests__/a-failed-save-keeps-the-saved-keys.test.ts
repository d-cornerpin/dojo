// A save of the keys file that fails half way (a full disk) leaves every saved key as it was, on disk and in use,
// and a keys file put back from a backup is read though it is older.
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'secrets-whole-'));
process.env.DOJO_HOME = home;
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }));

const { getCredentialMasterKey, getSearchApiKey, setSearchConfig } = await import('../loader.js');
const SECRETS = path.join(home, '.dojo', 'secrets.yaml');

afterEach(() => vi.restoreAllMocks());
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('the keys file', () => {
  it('survives a save that fails half way, and the failed change is not in force', () => {
    const master = getCredentialMasterKey();
    setSearchConfig('brave', 'first-key');
    const whole = fs.readFileSync(SECRETS, 'utf-8');

    const write = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, _data, options) => {
      write(file, '', options);
      throw new Error('ENOSPC: no space left on device');
    });
    expect(() => setSearchConfig('brave', 'second-key')).toThrow(/ENOSPC/);
    vi.restoreAllMocks();

    expect(fs.readFileSync(SECRETS, 'utf-8')).toBe(whole);
    expect(fs.readdirSync(path.dirname(SECRETS))).toEqual(['secrets.yaml']);
    expect(getSearchApiKey()).toBe('first-key');
    expect(getCredentialMasterKey()).toEqual(master);
  });

  it('is read again when an older copy is put back', () => {
    const older = fs.readFileSync(SECRETS, 'utf-8');
    setSearchConfig('brave', 'newer-key');
    fs.writeFileSync(SECRETS, older);
    fs.utimesSync(SECRETS, new Date(1_000_000), new Date(1_000_000));
    expect(getSearchApiKey()).toBe('first-key');
  });
});
