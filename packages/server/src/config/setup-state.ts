// Was setup finished? Read from the stored flag each time, and YES when unsure; isSetupCompleted (./platform.ts)
// is the spawn question and fails the other way. Who may enter without a login is the auth middleware's question.

import { getDb } from '../db/connection.js';
import { setConfigValue } from './config-value.js';

export function isPastFirstRun(): boolean {
  try {
    const row = getDb()
      .prepare("SELECT value FROM config WHERE key = 'setup_completed'")
      .get() as { value: string } | undefined;
    return row?.value === 'true';
  } catch {
    return true;
  }
}

export function markFirstRunComplete(): void {
  setConfigValue('setup_completed', 'true');
}
