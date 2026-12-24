import { redactHandedCredentials } from '../../credentials/secret-fields.js';
import { stripLeadingTimeStamp } from '../../memory/message-stamp.js';

/** The model's words as they are stored: handled secrets redacted, the routing tags and time stamps it copies
 *  from history gone; null when nothing is left. The live call keeps the real values. */
export async function wordsToStore(agentId: string, text: string): Promise<string | null> {
  const { stripSystemTags } = await import('../../services/imessage-bridge.js');
  return stripLeadingTimeStamp(stripSystemTags(redactHandedCredentials(agentId, text))).trim() || null;
}
