// The local voices, in the maker's order: every English voice of Phonon. Settings, setup, the agent's voice tool,
// the download and the saved-setting check all read this list.

export type VoiceGroup = 'US women' | 'US men' | 'UK women' | 'UK men' | 'Characters';
export interface Voice { id: string; name: string; group: VoiceGroup }

const BY_GROUP: Record<VoiceGroup, Array<[id: string, name: string]>> = {
  'US women': [
    ['NbpkqMVS3CJeq2j8', 'Zoey'], ['NIWIOv5vTi5eRMj8', 'Juniper'], ['vjFyp2BcCyTlUmYb', 'Everly'],
    ['4SZHfMpw-p46Ywgs', 'Harper'], ['bXwrkHhURL1VFJdG', 'Hadley'], ['nGzMHMPAWGaJFHOo', 'Delia'],
    ['Bla6SbVMczYnOhfK', 'Marlowe'], ['D6COLz20Hw7uh3UK', 'Brooklyn'],
  ],
  'US men': [
    ['LMDIYE0Oa377Qh6Z', 'Easton'], ['40QrMVgAxFiUnP9f', 'Micah'], ['0zLApsZfVLLNaEGl', 'Trevor'],
    ['_6Aslh2DxfmnRLmP', 'Russell'], ['qIxlZ7Ei8KvWlyQH', 'Preston'], ['d9XCyhjo4JhkHF1d', 'Miles'],
    ['6MFfc37kq0sBjBjy', 'Sterling'],
  ],
  'UK women': [
    ['6PWnV0Nq4wu7RVBT', 'Maeve'], ['GgfEkEJtxZR7gnpy', 'Freya'], ['uem82D50GRv2Dwma', 'Pippa'],
    ['y9bQqIDnyxwqK01t', 'Elodie-Rose'], ['gDT1nz7Ie36ZhL-C', 'Imogen'], ['m9MxpY6IUGXtWp76', 'Lottie'],
    ['gfP44RlHwr2kEwk7', 'Bryony'], ['4rdlkbxRv4m3UQTW', 'Tilly'],
  ],
  'UK men': [
    ['X6NceqF285Gr04gb', 'Alfie'], ['YyKcxPG7iIgS3jsK', 'Hugh'], ['zUCxzrOrugTSis03', 'Edwin'],
    ['JOW0vchyswkQUMDS', 'Spencer'], ['dME3IWyZBvmh1n1q', 'Toby'], ['Zn7g6NxLqXlJb7Qi', 'Teddy'],
    ['CF0NgaMwHMMrHZn0', 'Reuben'],
  ],
  Characters: [
    ['xPDpsV3F592srkjA', 'Captain Silas Blackwater'], ['nOykTmcH9ydsGGIc', 'Morwenna of the Deep'],
    ['lX3LavMNdlIbgEHH', 'Old Mortlake'], ['dGyGDKo2osj7h3s7', 'Azgorath'],
    ['cXoIXJ2llS8S0WOW', 'Fennick the Young Elf'], ['GXaSqMEmOg12OIYb', 'The Thing Under the Stairs'],
    ['xO8xQo3BrB8FuI6J', 'Vyrmathrax the Ancient'], ['cYtsRSxV5q9IMehn', 'Grub the Ogre'],
    ['gSgG5Tor0GPEnqzC', 'Master Aldric'], ['NIWoEurJHMJjyUTe', 'The Snow Queen'],
    ['y2eiKxtQo2B67deU', 'Sir Bramwell'], ['QXNr0SvkukLB4wPq', 'Fairy Godmother'],
  ],
};

export const VOICES: Voice[] = (Object.keys(BY_GROUP) as VoiceGroup[])
  .flatMap((group) => BY_GROUP[group].map(([id, name]) => ({ id, name, group })));

export const isVoice = (id: string): boolean => VOICES.some((v) => v.id === id);
export const firstVoiceOf = (group: VoiceGroup): Voice => VOICES.find((v) => v.group === group)!;

/** Easton: the voice of a Dojo whose owner has chosen none. */
export const DEFAULT_VOICE = firstVoiceOf('US men').id;

/** The local voice cannot speak slower or faster than this; the cloud voice can. */
export const LOCAL_SPEED = { min: 0.85, max: 1.42 };
