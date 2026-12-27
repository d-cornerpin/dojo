import { formatForPlainTextChannel } from '@dojo/shared';
import { unescapeLineBreaks } from '../agent/v2/classifiers/output.js';

// The words an iMessage carries, cleaned as any text message is. Line breaks are judged while the backticks still show.
export function sanitizeForIMessage(rawText: string): string {
  return formatForPlainTextChannel(unescapeLineBreaks(rawText));
}
