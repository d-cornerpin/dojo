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

// The paragraph a shipped profile once carried, with the colon and with the long dash before it.
const seededEarlier = (mark: string): string => `# User Profile

## Identity
- Name: not recorded yet

## What this file is
This profile has not been filled in. Nothing here is known about the person you work for${mark} the
lines above are placeholders, not facts, and you must not invent or assume any of them.

Learn who they are from what they actually say and do, and when something here genuinely matters
for the work in front of you, ask them plainly. Once they tell you, record it with
\`vault_remember\` and edit this file (Settings → Profile, or \`~/.dojo/prompts/USER.md\`) so it stops being
empty.
`;

describe('a profile seeded by an earlier version', () => {
  it.each([':', ' \u2014'])('never calls the saved name a placeholder, and still reads as seeded (%s)', (mark) => {
    writeUserProfile(seededEarlier(mark), 'engine');
    owner.set = true; owner.name = 'Shopkeeper';
    expect(readUserProfile()).toBe(composeUserProfile({ userName: 'Shopkeeper' }));
    expect(userProfileIsEngineSeeded()).toBe(true);
  });
});
