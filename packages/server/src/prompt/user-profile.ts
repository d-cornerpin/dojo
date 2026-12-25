// USER.md has one source of truth: every read, write and default goes through this module.
// Storage stays the file ~/.dojo/prompts/USER.md (owners edit it by hand); the assembler reads it whole each time.

import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../home.js';
import { createLogger } from '../logger.js';
import { getOwnerName, ownerNameIsSet } from '../config/platform.js';
import { DEFAULT_USER_MD } from './templates.js';

const logger = createLogger('user-profile');

export const UNSET_NAME_LINE = '- Name: not recorded yet';

export const USER_PROFILE_FILENAME = 'USER.md';

/** Resolved per call, not at load: `homeDir()` follows `DOJO_TEST_HOME_ROOT`, which a suite sets per run. */
export function userProfilePath(): string {
  return path.join(homeDir(), '.dojo', 'prompts', USER_PROFILE_FILENAME);
}

// Shipped wording that calls a filled-in profile empty; files seeded with it still carry it, with either mark.
const EMPTY_CLAIM = /This profile has not been filled in\. Nothing here is known about the person you work for(?: \u2014|:) the\s+lines above are placeholders, not facts, and you must not invent or assume any of them\./;
const STILL_EMPTY = /\) so it stops being\s+empty\./;

/** A stored or default profile as it is read: today's wording, and the saved Profile name on the first `- Name:`
 *  line. `ownerNameIsSet()` reads the settings row, so a person genuinely named "User" still counts as set. */
function asRead(md: string): string {
  const current = md
    .replace(EMPTY_CLAIM, 'Only what is written in this file is known about the person you work for. Do not invent or assume the\nrest.')
    .replace(STILL_EMPTY, ').');
  return ownerNameIsSet() ? current.replace(/^-\s*Name:.*$/m, () => `- Name: ${getOwnerName()}`) : current;
}

export function defaultUserProfile(): string {
  return asRead(DEFAULT_USER_MD);
}

/** Throws if the file exists but is unreadable, so an editor Save cannot overwrite it with the default. */
export function readUserProfileForEditor(): string {
  const p = userProfilePath();
  if (fs.existsSync(p)) return asRead(fs.readFileSync(p, 'utf-8'));
  return readUserProfile();
}

/** The stored profile, else the default seeded to disk once; an edited copy is never overwritten. */
export function readUserProfile(): string {
  const p = userProfilePath();

  if (fs.existsSync(p)) {
    try {
      return asRead(fs.readFileSync(p, 'utf-8'));
    } catch (err) {
      logger.warn('failed to read the owner profile, using the shipped default', {
        error: err instanceof Error ? err.message : String(err),
      });
      return defaultUserProfile();
    }
  }

  const seed = defaultUserProfile();
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, seed, 'utf-8');
    logger.info('seeded the owner profile from the shipped default');
  } catch {
    // Non-fatal: the assembly runs on the in-memory default.
  }
  return seed;
}

/** True when no person wrote the profile: absent, blank, or byte-equal to a default this module composes.
 *  A file that cannot be read may hold a person's words, so it is not. */
export function userProfileIsEngineSeeded(): boolean {
  const p = userProfilePath();
  let stored: string;
  try {
    if (!fs.existsSync(p)) return true;
    stored = fs.readFileSync(p, 'utf-8');
  } catch {
    return false;
  }
  if (stored.trim().length === 0) return true;
  return asRead(stored) === defaultUserProfile();
}

/** The one write door, shared by the dashboard edit route and the setup form. */
export function writeUserProfile(content: string, by: 'dashboard' | 'oobe' | 'engine'): void {
  const p = userProfilePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, 'utf-8');
  logger.info('owner profile written', { by, chars: content.length });
}

export interface OwnerProfileFields {
  readonly userName?: string;
  readonly userRole?: string;
  readonly userPreferences?: string;
}

/** The default with the setup form's fields substituted in; a blank field contributes nothing. */
export function composeUserProfile(fields: OwnerProfileFields): string {
  const name = (fields.userName ?? '').trim();
  const role = (fields.userRole ?? '').trim();
  const prefs = (fields.userPreferences ?? '').trim();

  let md = name
    ? DEFAULT_USER_MD.replace(UNSET_NAME_LINE, () => `- Name: ${name}`)
    : defaultUserProfile();

  if (role) {
    const anchor = name ? `- Name: ${name}` : null;
    const nameLine = anchor && md.includes(anchor) ? anchor
      : md.split('\n').find((l) => /^-\s*Name:/.test(l));
    if (nameLine) md = md.replace(nameLine, () => `${nameLine}\n- Role: ${role}`);
  }

  if (prefs) {
    // A section, so the default text (including its "only what is written here" paragraph) stays.
    md = `${md.replace(/\n+$/, '')}\n\n## Preferences\n${prefs.replace(/\n+$/, '')}\n`;
  }

  return md;
}
