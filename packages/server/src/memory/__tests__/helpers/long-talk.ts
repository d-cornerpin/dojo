import { CHARS_PER_TOKEN } from '../../budget.js';
import { KEPT_AS_WRITTEN_TOKENS } from '../../summary-target.js';

const FILLER = 'The crew went over the manifest once more. ';

/** `text` followed by small talk, so that it is over the size a note is kept at and a writer is asked for its summary. */
export const longTalk = (text: string): string => `${text} ${FILLER.repeat(Math.ceil((KEPT_AS_WRITTEN_TOKENS * CHARS_PER_TOKEN) / FILLER.length) + 1).trim()}`;
