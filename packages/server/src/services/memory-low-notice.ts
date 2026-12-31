import { getDb } from '../db/connection.js';
import { setConfigValue } from '../config/config-value.js';
import { createLogger } from '../logger.js';
import { sendAlert } from './imessage-bridge.js';
import { ownerConditionCleared, tellOwner } from '../healer/owner-notices.js';

const logger = createLogger('memory-low-notice');

/** 'swapping' is macOS's warning with swap written fast; null when macOS could not be read. */
export type MemoryState = 'normal' | 'warning' | 'swapping' | 'critical' | null;

const CRITICAL_WORDS = 'Your Mac is critically short of memory, so the Dojo may slow down or stop. Quitting apps you are not using frees memory.';
const SWAPPING_WORDS = 'Your Mac is short of memory and is writing it to disk, so the Dojo may be slow. Until this passes, only your main agent can start new helpers. Quitting apps you are not using frees memory.';

/** The card follows the state. Only critical texts, once until normal is seen: a config row holds that, so a restart
 *  in between does not text again. */
export function noteMemory(state: MemoryState): void {
  if (state === null) return;
  try {
    const texted = !!getDb().prepare("SELECT 1 FROM config WHERE key = 'owner_notice_memory_low'").get();
    if (state === 'normal' && texted) getDb().prepare("DELETE FROM config WHERE key = 'owner_notice_memory_low'").run();
    if (state === 'swapping') tellOwner('memory-low', SWAPPING_WORDS);
    else if (state !== 'critical') ownerConditionCleared('memory-low');
    else {
      if (!texted) setConfigValue('owner_notice_memory_low', JSON.stringify({ at: Date.now() }));
      tellOwner('memory-low', CRITICAL_WORDS);
      if (!texted) void sendAlert(CRITICAL_WORDS, 'critical', { kind: 'mac-critical' });
    }
  } catch (err) {
    logger.warn('Memory notice check failed', { error: err instanceof Error ? err.message : String(err) });
  }
}
