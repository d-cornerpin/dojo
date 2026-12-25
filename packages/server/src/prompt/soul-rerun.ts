import { assertSoulReadable, readSoulFile, writeSoulFile, soulFileForAgent } from './assembler.js';
import { composePrimarySoul, RULES_HEADING, type OobeSoulFields } from './oobe-soul.js';
import { DEFAULT_SOUL_MD } from './templates.js';
import { getPrimaryAgentId } from '../config/platform.js';

// Setup over the primary soul: an edited soul the owner did not restyle is left alone; otherwise only its style and rules lines change.
export function writeOobeSoul(fields: OobeSoulFields, restyle: boolean): { soul: string; noRules: boolean } {
  const soul = soulFileForAgent(getPrimaryAgentId()) ?? { file: 'SOUL.md', fallback: DEFAULT_SOUL_MD };
  assertSoulReadable(soul);   // an unreadable soul reads as the default, and must not be written over
  const stored = readSoulFile(soul);
  const edited = stored.trim() !== '' && stored !== soul.fallback;
  if (edited && !restyle) return { soul: stored, noRules: false };
  const base = edited ? stored : soul.fallback || DEFAULT_SOUL_MD;
  const composed = composePrimarySoul(fields, base);
  if (composed !== stored) writeSoulFile(soul, composed);
  return { soul: composed, noRules: !base.includes(RULES_HEADING) };
}
