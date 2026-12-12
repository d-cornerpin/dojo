// The ONE decider of where a memory came from, and the words a model sees for it. A label decides nothing:
// no refusal, no skipped pin, no change in compression follows from it.

import { isDreamerAgent } from '../config/platform.js';
import { turnReadOutsideText } from '../tools/inbound-fences.js';
import type { VaultSource } from '@dojo/shared';

export function entrySourceFor(agentId: string, content: string, opts: { verbatim: boolean }): VaultSource {
  // First match wins. The outside arm asks the open turn what it read; `content` and `opts.verbatim` feed later arms.
  if (turnReadOutsideText(agentId)) return 'outside';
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