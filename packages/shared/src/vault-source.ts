// The one list of where a memory came from. Only the values are shared; the words live with each audience.
export const VAULT_SOURCES = ['owner', 'agent', 'outside', 'dreamer', 'squad_share'] as const;
export type VaultSource = typeof VAULT_SOURCES[number];
/** How far back the Vault's recently-hidden listing reaches. */
export const RECENTLY_HIDDEN_DAYS = 14;

// One fact read from pasted notes, shown for ticking before it is saved.
export interface ImportedFact { type: string; content: string }
