// The starter techniques: the three shipped techniques offered once on every Dojo, each marked as offered
// by one config key. Not the dashboard's starter routines (ready jobs to ask for).
import path from 'node:path';
import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { setConfigValue } from '../config/config-value.js';
import { readPlatformTemplate } from '../prompt/assembler.js';
import { emptyDependencyManifest } from './dependencies.js';
import { collectTechniqueFiles, removeFolder } from './share-disk.js';
import { createTechnique, getTechnique, TECHNIQUES_DIR } from './store.js';

const logger = createLogger('starter-techniques');

interface Starter { id: string; displayName: string; description: string; tags: string[]; file: string; }

export const STARTER_TECHNIQUES: readonly Starter[] = [
  { id: 'daily-brief', displayName: 'Daily brief', description: "Gathers the day's schedule, clashes, prep, urgent mail and open work first, then writes one brief in a fixed order, spoken when asked.", tags: ['brief', 'routine'], file: 'TECHNIQUE-daily-brief.md' },
  { id: 'fill-in-a-form', displayName: 'Fill in a form from an email', description: 'Saves a PDF form from an email, fills what is known, asks the owner once for the rest, and returns or sends the filled form.', tags: ['forms', 'pdf', 'email'], file: 'TECHNIQUE-fill-in-a-form.md' },
  { id: 'spending-tracker', displayName: 'Spending tracker from a bank export', description: 'Sorts a bank or card export into categories and adds only new rows to one spending spreadsheet, then reports the totals.', tags: ['money', 'spreadsheet'], file: 'TECHNIQUE-spending-tracker.md' },
];

/** True when the folder holds exactly what installing this text writes: nothing edited, nothing added. */
function holdsOnlyShipped(folder: string, text: string): boolean {
  const { entries, skippedLinks } = collectTechniqueFiles(folder);
  const shipped = new Map([['TECHNIQUE.md', text], ['dependencies.json', JSON.stringify(emptyDependencyManifest(), null, 2) + '\n']]);
  return skippedLinks.length === 0 && entries.length === shipped.size && entries.every((e) => e.content === shipped.get(e.relPath));
}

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
        // A rollback puts the older database back but leaves the folder; an untouched one is made anew.
        const folder = path.join(TECHNIQUES_DIR, starter.id);
        if (holdsOnlyShipped(folder, text)) removeFolder(folder);
        createTechnique({ name: starter.id, displayName: starter.displayName, description: starter.description, instructions: text, tags: starter.tags, publish: true, authorAgentName: 'Dojo' });
      }
      setConfigValue(key, new Date().toISOString());
    } catch (err) {
      logger.warn('Starter technique install failed (non-fatal)', { id: starter.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
}
