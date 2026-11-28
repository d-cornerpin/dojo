// The one reader of the Healer's mode (a leaf: the daily cycle and the injury path share it). Monitor only reports.
import { getDb } from '../db/connection.js';
export const healerRepairs = (): boolean => (getDb().prepare("SELECT value FROM config WHERE key = 'healer_mode'").get() as { value: string } | undefined)?.value !== 'monitor';
