import { redactHandedCredentials } from '../../credentials/secret-fields.js';
import { stripLeadingTimeStamp } from '../../memory/message-stamp.js';

/** Strips dashboard-only routing tags (e.g. "[SENT VIA IMESSAGE to <owner>]") the LLM copied into its reply. */
export function stripSystemTags(text: string): string {
  return text
    .replace(/\s*\[SENT VIA IMESSAGE to [^\]]+\][^\n]*\n?/gi, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The model's words as they are stored: handled secrets redacted, the routing tags and time stamps it copies
 *  from history gone; null when nothing is left. The live call keeps the real values. */
export function wordsToStore(agentId: string, text: string): string | null {
  return stripLeadingTimeStamp(stripSystemTags(redactHandedCredentials(agentId, text))).trim() || null;
}
