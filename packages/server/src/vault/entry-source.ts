// The ONE decider of where a memory came from, and the words a model sees for it. A label decides nothing:
// no refusal, no skipped pin, no change in compression follows from it.

import { isDreamerAgent } from '../config/platform.js';
import { turnReadOutsideText } from '../tools/inbound-fences.js';
import { turnContext } from '../agent/turn-context.js';
import type { VaultSource } from '@dojo/shared';

// Exemption: user-explicit standing instructions ("remember that", "always", "never", "from now on")
// are saved as-is. Matched conservatively; a borderline entry saving uncompressed is the safe direction.
const STANDING_INSTRUCTION_RE =
  /\b(?:remember (?:that|to|this)|i want you to remember|make sure you (?:remember|always|never)|always|never|from now on|going forward|from this point on|do not ever)\b/i;

export function isStandingInstruction(content: string): boolean {
  return STANDING_INSTRUCTION_RE.test(content);
}

export function entrySourceFor(agentId: string, content: string, opts: { verbatim: boolean }): VaultSource {
  // First match wins. The outside arm asks the open turn what it read; `content` and `opts.verbatim` feed later arms.
  if (turnReadOutsideText(agentId)) return 'outside';
  // The owner's own word-for-word request or standing instruction, in a turn that serves him.
  if ((opts.verbatim || isStandingInstruction(content)) && turnContext(agentId)?.address?.isOwner === true) return 'owner';
  if (isDreamerAgent(agentId)) return 'dreamer';
  return 'agent';
}

// The words each source gets when a memory is shown to a model. 'agent' and any value not in the map
// render nothing, so no stored byte moves for a model that already saw the pinned block.
const MODEL_SOURCE_WORDS: Record<string, string> = {
  owner: 'from the owner',
  outside: 'saved after reading outside text',
  dreamer: 'from the nightly review',
  squad_share: 'shared by a squad',
};

export function formatSourceNote(source: string): string {
  const words = MODEL_SOURCE_WORDS[source];
  return words ? `, ${words}` : '';
}