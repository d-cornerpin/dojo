// The owner's name in the profile the agent is given comes from the saved Profile name, so an older name
// line left in USER.md (an upgrade, a hand edit) never wins; every other line of the file stays as written.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';

const { HOME } = vi.hoisted(() => ({
  HOME: `${(process.env.DOJO_TEST_HOME_ROOT || require('node:os').tmpdir())}/dojo-profile-name-${process.pid}`,
}));
vi.mock('../../home.js', () => ({ homeDir: (): string => HOME, dojoDir: (...s: string[]): string => `${HOME}/.dojo/${s.join('/')}` }));

const owner = { name: 'User', set: false };
vi.mock('../../config/platform.js', async (orig) => ({ ...(await orig<typeof import('../../config/platform.js')>()), getOwnerName: () => owner.name, ownerNameIsSet: () => owner.set }));

import { readUserProfile, readUserProfileForEditor, writeUserProfile, userProfileIsEngineSeeded, composeUserProfile } from '../user-profile.js';

beforeEach(() => { fs.rmSync(HOME, { recursive: true, force: true }); owner.name = 'User'; owner.set = false; });
afterEach(() => { fs.rmSync(HOME, { recursive: true, force: true }); });

describe('the profile name the agent reads is the saved one', () => {
  it('a stale name line in the file is read as the saved name, and the rest of the file is kept', () => {
    writeUserProfile('# User Profile\n\n- Name: Old Setup Name\n- Role: runs a bike shop\n', 'dashboard');
    owner.set = true; owner.name = 'Shopkeeper';
    expect(readUserProfile()).toBe('# User Profile\n\n- Name: Shopkeeper\n- Role: runs a bike shop\n');
    expect(readUserProfileForEditor()).toBe('# User Profile\n\n- Name: Shopkeeper\n- Role: runs a bike shop\n');
  });

  it('with no saved name the file line stands, and a seeded profile renamed later still reads as seeded', () => {
    writeUserProfile('- Name: Patron\n', 'dashboard');
    expect(readUserProfile()).toBe('- Name: Patron\n');
    owner.set = true; owner.name = 'Shopkeeper';
    writeUserProfile(composeUserProfile({ userName: 'Shopkeeper' }), 'oobe');
    owner.name = 'Shopkeeper Florist';
    expect(userProfileIsEngineSeeded()).toBe(true);
  });
});
