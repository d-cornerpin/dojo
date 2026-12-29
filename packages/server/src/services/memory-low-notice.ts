import { getDb } from '../db/connection.js';
import { setConfigValue } from '../config/config-value.js';
import { createLogger } from '../logger.js';
import { sendAlert } from './imessage-bridge.js';
import { ownerConditionCleared, tellOwner } from '../healer/owner-notices.js';

const logger = createLogger('memory-low-notice');

// Told once per critical stretch: texts when macOS reports critical pressure, again only after it was seen normal.
// The latch is a config row, so a restart mid-stretch does not text again; the card follows the latest known level.
const MEMORY_LOW_WORDS = 'Your Mac is critically short of memory, so the Dojo may slow down or stop. Quitting apps you are not using frees memory.';

function readMemoryLow(): { at: number; warning?: boolean } | null {
  const row = getDb().prepare("SELECT value FROM config WHERE key = 'owner_notice_memory_low'").get() as { value: string } | undefined;
  try { return row ? JSON.parse(row.value) as { at: number; warning?: boolean } : null; } catch { return { at: 0 }; }
}

function writeMemoryLow(value: { at: number; warning?: boolean } | null): void {
  if (value === null) getDb().prepare("DELETE FROM config WHERE key = 'owner_notice_memory_low'").run();
  else setConfigValue('owner_notice_memory_low', JSON.stringify(value));
}

/** The pressure level read: critical tells the owner, normal re-arms. A warning clears only the card. */
export function noteCriticalMemory(level: 1 | 2 | 4 | null): void {
  try {
    const told = readMemoryLow();
    if (level === 4 && (!told || told.warning)) {
      writeMemoryLow({ at: told?.at ?? Date.now() });
      tellOwner('memory-low', MEMORY_LOW_WORDS);
      if (!told) void sendAlert(MEMORY_LOW_WORDS, 'critical', { kind: 'mac-critical' });
    } else if (level === 2 && told && !told.warning) {
      writeMemoryLow({ at: told.at, warning: true });
      ownerConditionCleared('memory-low');
    } else if (level === 1 && told !== null) {
      writeMemoryLow(null);
      ownerConditionCleared('memory-low');
    }
  } catch (err) {
    logger.warn('Critical-memory notice check failed', { error: err instanceof Error ? err.message : String(err) });
  }
}

/** True until the pressure is seen normal again; the scheduler tick re-reads it. */
export function memoryLowStanding(): boolean {
  try { return readMemoryLow() !== null; } catch { return false; }
}
