// The starter techniques: the three shipped techniques offered once on every Dojo, each marked as offered
// by one config key. Not the dashboard's starter routines (ready jobs to ask for).
import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { setConfigValue } from '../config/config-value.js';
import { readPlatformTemplate } from '../prompt/assembler.js';
import { createTechnique, getTechnique } from './store.js';

const logger = createLogger('starter-techniques');

interface Starter { id: string; displayName: string; description: string; tags: string[]; file: string; }

export const STARTER_TECHNIQUES: readonly Starter[] = [
  { id: 'daily-brief', displayName: 'Daily brief', description: "Gathers the day's schedule, clashes, prep, urgent mail and open work first, then writes one brief in a fixed order, spoken when asked.", tags: ['brief', 'routine'], file: 'TECHNIQUE-daily-brief.md' },
  { id: 'fill-in-a-form', displayName: 'Fill in a form from an email', description: 'Saves a PDF form from an email, fills what is known, asks the owner once for the rest, and returns or sends the filled form.', tags: ['forms', 'pdf', 'email'], file: 'TECHNIQUE-fill-in-a-form.md' },
  { id: 'spending-tracker', displayName: 'Spending tracker from a bank export', description: 'Sorts a bank or card export into categories and adds only new rows to one spending spreadsheet, then reports the totals.', tags: ['money', 'spreadsheet'], file: 'TECHNIQUE-spending-tracker.md' },
];

// The boot hook: never throws, so a bad starter cannot stop the boot. A missing shipped file sets no key
// and is retried next boot; an id the owner already has is left untouched and never offered again.
export function installStarterTechniquesOnce(): void {
  for (const starter of STARTER_TECHNIQUES) {
    try {
      const key = `starter_technique.${starter.id}`;
      if (getDb().prepare('SELECT 1 FROM config WHERE key = ?').get(key)) continue;
      const text = readPlatformTemplate(starter.file);
      if (text === null) continue;
      if (!getTechnique(starter.id)) {
        createTechnique({ name: starter.id, displayName: starter.displayName, description: starter.description, instructions: text, tags: starter.tags, publish: true, authorAgentName: 'Dojo' });
      }
      setConfigValue(key, new Date().toISOString());
    } catch (err) {
      logger.warn('Starter technique install failed (non-fatal)', { id: starter.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
}
