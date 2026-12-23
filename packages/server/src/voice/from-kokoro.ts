// A Mac that spoke with Kokoro moves to Phonon at start: its saved voice becomes the nearest new one, the owner is
// told once, and Kokoro's files go when Phonon is whole. An old voice name or the old folder is the sign.

import { getConfigValue, setConfigValue } from '../config/config-value.js';
import { tellOwner, toldAtMs } from '../healer/owner-notices.js';
import { listCustomVoices } from './custom-voices.js';
import { deleteKokoro, isKokoroOnDisk } from './model-manager.js';
import { downloadPhonon } from './tts-service.js';
import { DEFAULT_VOICE, VOICES, firstVoiceOf, type VoiceGroup } from './voices.js';

const CARD = 'newvoice';
/** Kokoro's names, built-in and imported alike, start with the accent and the gender. */
const NEAREST: Record<string, VoiceGroup> = { af: 'US women', am: 'US men', bf: 'UK women', bm: 'UK men' };

export async function moveFromKokoro(): Promise<void> {
  const saved = getConfigValue('voice.preferred_voice') ?? '';
  const group = NEAREST[/^([ab][fm])_/.exec(saved)?.[1] ?? ''];
  const wasOnDisk = isKokoroOnDisk();

  if (group) {
    const voice = firstVoiceOf(group);
    const imported = listCustomVoices().find((v) => v.id === saved)?.name;
    const old = imported ?? saved[3].toUpperCase() + saved.slice(4);
    setConfigValue('voice.preferred_voice', voice.id);
    tellOwner(CARD, `Your agents have a new, better local voice. ${old} became ${voice.name}; pick another in Settings, Voice.`
      + (imported ? ` Your own voice ${imported} does not work with it; the file is kept.` : ''));
  } else if (wasOnDisk && toldAtMs(CARD) === null) {
    tellOwner(CARD, `Your agents have a new, better local voice, ${VOICES.find((v) => v.id === DEFAULT_VOICE)!.name}; pick another in Settings, Voice.`);
  }

  if (wasOnDisk) await downloadPhonon();
  await deleteKokoro();
}
