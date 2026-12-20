import { Hono } from 'hono';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createLogger } from '../../logger.js';
import { DEFAULT_SOUL_MD as DEFAULT_SOUL, DEFAULT_USER_MD as DEFAULT_USER } from '../../prompt/templates.js';
import { noteRouteFailure } from './route-failure.js';
import { homeDir } from '../../home.js';
import { writeOobeSoul } from '../../prompt/soul-rerun.js';
import { isPastFirstRun } from '../../config/setup-state.js';
import { refuseStaleWholeDocument } from './whole-document-guard.js';
import { readUserProfile, readUserProfileForEditor, writeUserProfile, composeUserProfile, userProfileIsEngineSeeded } from '../../prompt/user-profile.js';
import { ownerMailboxes } from '../../services/owner-mailboxes.js';

const logger = createLogger('config-routes');

export const identityRouter = new Hono();

const PROMPTS_DIR = path.join(homeDir(), '.dojo', 'prompts');

const IDENTITY_FILES: Record<string, { filename: string; defaultContent: string }> = {
  soul: { filename: 'SOUL.md', defaultContent: DEFAULT_SOUL },
  user: { filename: 'USER.md', defaultContent: DEFAULT_USER },
  'SOUL.md': { filename: 'SOUL.md', defaultContent: DEFAULT_SOUL },
  'USER.md': { filename: 'USER.md', defaultContent: DEFAULT_USER },
};

// GET /identity/:file
identityRouter.get('/identity/:file', (c) => {
  const fileKey = c.req.param('file');
  const entry = IDENTITY_FILES[fileKey];
  if (!entry) {
    return c.json({ ok: false, error: `Unknown identity file: ${fileKey}` }, 400);
  }

  // USER.md goes through its one source of truth; the route neither computes the path nor composes the default.
  if (entry.filename === 'USER.md') {
    try {
      return c.json({ ok: true, data: { content: readUserProfileForEditor(), mailboxes: ownerMailboxes() } });
    } catch (err) {
      noteRouteFailure(c, logger, err);
      return c.json({ ok: false, error: 'Your profile could not be read. Try again.' }, 500);   // never the shipped default
    }
  }

  const filePath = path.join(PROMPTS_DIR, entry.filename);
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf-8');
  } catch {
    content = entry.defaultContent;
  }

  return c.json({ ok: true, data: { content } });
});

// PUT /identity/:file
identityRouter.put('/identity/:file', async (c) => {
  const fileKey = c.req.param('file');
  const entry = IDENTITY_FILES[fileKey];
  if (!entry) {
    return c.json({ ok: false, error: `Unknown identity file: ${fileKey}` }, 400);
  }

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.content !== 'string') {
    return c.json({ ok: false, error: 'content string is required' }, 400);
  }

  // Saved whole: it must be built on the text the page read (`base`), and a blank is never silently saved over a real one.
  {
    let current: string;
    try {
      current = entry.filename === 'USER.md'
        ? readUserProfileForEditor()
        : (() => { const f = path.join(PROMPTS_DIR, entry.filename); return fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : entry.defaultContent; })();
    } catch (err) {
      noteRouteFailure(c, logger, err);
      return c.json({ ok: false, error: 'The saved document could not be read, so nothing was changed. Try again.' }, 500);
    }
    const refusal = refuseStaleWholeDocument('document', body.content, body.base, current);
    if (refusal) return c.json({ ok: false, error: refusal.error, current: refusal.current }, refusal.status);
  }

  // The dashboard edit door for USER.md, the same door the OOBE writes through.
  if (entry.filename === 'USER.md') {
    writeUserProfile(body.content, 'dashboard');
    return c.json({ ok: true, data: { message: 'Updated' } });
  }

  const filePath = path.join(PROMPTS_DIR, entry.filename);
  fs.mkdirSync(PROMPTS_DIR, { recursive: true });
  fs.writeFileSync(filePath, body.content, 'utf-8');

  logger.info('Identity file updated', { file: fileKey });
  return c.json({ ok: true, data: { message: 'Updated' } });
});

// POST /identity/generate
identityRouter.post('/identity/generate', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body) {
    return c.json({ ok: false, error: 'Request body required' }, 400);
  }

  // The OOBE substitutes into the shipped defaults and composes nothing: both composers live beside the
  // text they seed from (`prompt/oobe-soul.ts`, `prompt/user-profile.ts`) and the writes go through the
  // one soul door and the one profile door.
  const { communicationStyle, rules = '', userName = '', userRole = '', userPreferences = '' } = body;

  const { soul, noRules } = writeOobeSoul({ communicationStyle, rules }, isPastFirstRun(), body.restyle === true);

  // Only while no human has written in it: a guard of "absent, or under 20 characters" cannot tell the
  // engine's own ~600-byte seed from an owner's profile.
  if (userProfileIsEngineSeeded()) {
    writeUserProfile(composeUserProfile({ userName, userRole, userPreferences }), 'oobe');
  }
  // The response is what is on disk, not what we composed: the guard above declines to overwrite a
  // profile a person wrote, so echoing the composed text would claim the owner's words were replaced.
  const user = readUserProfile();

  logger.info('Identity files generated', { style: communicationStyle, namedOwner: !!String(userName).trim() });
  return c.json({ ok: true, data: { soul, user, soulHasNoRules: noRules } });
});
