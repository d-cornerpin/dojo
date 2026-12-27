// Microsoft account registry: up to five accounts per KIND ('agent' / 'user') in microsoft_accounts.
// KIND is the permission boundary. Pure storage, no OAuth or token refresh. account_type is 'msa'
// (personal) or 'entra' (work/school). Mirrors google/accounts.ts.
// seedMicrosoftAccountsFromConfig() bridges the legacy ms_* / ms_user_* keys into position-1 rows,
// keeping the old defaults (agent watch/send ON, user OFF; services all on).

import crypto from 'node:crypto';
import { getDb } from '../db/connection.js';
import { getConfigValue } from '../config/config-value.js';
import { patchAssignments } from '../db/patch.js';
import { openSecretColumn, sealSecretColumn } from '../credentials/at-rest.js';
import { createLogger } from '../logger.js';
import { bumpToolConfigGeneration } from '../agent/tool-config-generation.js';
import { noteSignInExpired, signInRestored, accountRemoved } from '../services/account-owner-cards.js';
import { reconcileWatcherCards } from '../services/watcher-owner-cards.js';

const logger = createLogger('microsoft-accounts');

export const MAX_MS_ACCOUNTS_PER_KIND = 5;

export type MicrosoftAccountKind = 'agent' | 'user';
export type MicrosoftAccountType = 'msa' | 'entra';

export interface MicrosoftAccount {
  id: string;
  kind: MicrosoftAccountKind;
  position: number;
  email: string | null;
  accountType: MicrosoftAccountType | null;
  enabled: boolean;
  connected: boolean;
  accessToken: string | null;
  refreshToken: string | null;
  tokenExpiresAt: number | null;
  grantedScopes: string | null;
  enabledServices: string | null;
  watchEmail: boolean;
  sendEmail: boolean;
  lastVerifiedAt: string | null;
  graphUserId: string | null;
  tenantId: string | null;
}

interface MicrosoftAccountRow {
  id: string;
  kind: MicrosoftAccountKind;
  position: number;
  email: string | null;
  account_type: MicrosoftAccountType | null;
  enabled: number;
  connected: number;
  access_token: string | null;
  refresh_token: string | null;
  token_expires_at: number | null;
  granted_scopes: string | null;
  enabled_services: string | null;
  watch_email: number;
  send_email: number;
  last_verified_at: string | null;
  graph_user_id: string | null;
  tenant_id: string | null;
}

function rowToAccount(r: MicrosoftAccountRow): MicrosoftAccount {
  return {
    id: r.id,
    kind: r.kind,
    position: r.position,
    email: r.email,
    accountType: r.account_type,
    enabled: r.enabled === 1,
    connected: r.connected === 1,
    // The one place this table's OAuth columns are decoded.
    accessToken: openSecretColumn(r.access_token, 'microsoft_accounts.access_token'),
    refreshToken: openSecretColumn(r.refresh_token, 'microsoft_accounts.refresh_token'),
    tokenExpiresAt: r.token_expires_at,
    grantedScopes: r.granted_scopes,
    enabledServices: r.enabled_services,
    watchEmail: r.watch_email === 1,
    sendEmail: r.send_email === 1,
    lastVerifiedAt: r.last_verified_at,
    graphUserId: r.graph_user_id,
    tenantId: r.tenant_id,
  };
}

// ── Reads ──

export function listMicrosoftAccounts(kind?: MicrosoftAccountKind): MicrosoftAccount[] {
  const db = getDb();
  const rows = (kind
    ? db.prepare('SELECT * FROM microsoft_accounts WHERE kind = ? ORDER BY position').all(kind)
    : db.prepare("SELECT * FROM microsoft_accounts ORDER BY kind = 'user', position").all()
  ) as MicrosoftAccountRow[];
  return rows.map(rowToAccount);
}

export function getMicrosoftAccount(id: string): MicrosoftAccount | null {
  const row = getDb().prepare('SELECT * FROM microsoft_accounts WHERE id = ?').get(id) as MicrosoftAccountRow | undefined;
  return row ? rowToAccount(row) : null;
}

export function getPrimaryMicrosoftAccount(kind: MicrosoftAccountKind): MicrosoftAccount | null {
  const row = getDb()
    .prepare('SELECT * FROM microsoft_accounts WHERE kind = ? ORDER BY position LIMIT 1')
    .get(kind) as MicrosoftAccountRow | undefined;
  return row ? rowToAccount(row) : null;
}

export function resolveMicrosoftAccount(kind: MicrosoftAccountKind, email?: string | null): MicrosoftAccount | null {
  const accounts = listMicrosoftAccounts(kind);
  if (email) {
    const norm = email.trim().toLowerCase();
    return accounts.find(a => (a.email ?? '').toLowerCase() === norm) ?? null;
  }
  const connected = accounts.filter(a => a.connected);
  if (connected.length === 1) return connected[0];
  if (connected.length === 0 && accounts.length === 1) return accounts[0];
  return null;
}

export function resolveMicrosoftAccountForTool(
  kind: MicrosoftAccountKind,
  email?: string | null,
): { account: MicrosoftAccount } | { error: string } {
  const account = resolveMicrosoftAccount(kind, email);
  // resolveMicrosoftAccount can return a lone DISCONNECTED account; only a connected one is a success
  // here, so no call runs against stale tokens.
  if (account && account.connected) return { account };
  const connected = listMicrosoftAccounts(kind).filter(a => a.connected);
  if (connected.length === 0) {
    // Name the sibling slot when it is the one that is connected (same as google/accounts.ts).
    const sibling = kind === 'agent' ? 'user' : 'agent';
    const siblingConnected = listMicrosoftAccounts(sibling).some(a => a.connected);
    const pointer = siblingConnected
      ? ` Your ${sibling} Microsoft account IS connected: the ${sibling === 'user' ? '`user_` tool variants read' : 'unprefixed tools read'} that one.`
      : '';
    return { error: `No ${kind} Microsoft account is connected. Connect one in Settings → Channels (${kind === 'user' ? "User's" : "Agent's"} Microsoft Accounts card).${pointer}` };
  }
  const emails = connected.map(a => a.email ?? a.id).join(', ');
  if (email) {
    return { error: `No connected ${kind} Microsoft account matches "${email}". Available: ${emails}.` };
  }
  return { error: `More than one ${kind} Microsoft account is connected: say which with the \`account\` parameter. Available: ${emails}.` };
}

/** Read-side resolution of a slot's account. */
export interface MicrosoftReadResolution {
  account: MicrosoftAccount;
  /** True when this slot has more than one CONNECTED account, so a narrow read
   *  result should name the account it read (self-describing header). */
  labelAccount: boolean;
}

/**
 * READ-only resolver (mirrors google/accounts.ts resolveGoogleAccountForRead). With several connected
 * accounts and none named it defaults to the lowest-position one and sets `labelAccount`, rather than
 * bouncing with an ask-which-account error. The write resolver keeps that error on purpose: do not merge.
 */
export function resolveMicrosoftAccountForRead(
  kind: MicrosoftAccountKind,
  email?: string | null,
): MicrosoftReadResolution | { error: string } {
  const connected = listMicrosoftAccounts(kind).filter(a => a.connected);
  if (email) {
    // Named account: reuse the strict resolver so a bad/unmatched email still errors.
    const strict = resolveMicrosoftAccountForTool(kind, email);
    if ('error' in strict) return strict;
    return { account: strict.account, labelAccount: connected.length > 1 };
  }
  if (connected.length === 0) {
    // No connected account: reuse the strict resolver's not-connected error.
    return resolveMicrosoftAccountForTool(kind, email) as { error: string };
  }
  if (connected.length === 1) {
    return { account: connected[0], labelAccount: false };
  }
  // >1 connected, none named: default to the lowest-position connected account
  // (= position-1/primary when it is connected) and label it.
  return { account: connected[0], labelAccount: true };
}

export function countMicrosoftAccounts(kind: MicrosoftAccountKind): number {
  const r = getDb().prepare('SELECT COUNT(*) AS n FROM microsoft_accounts WHERE kind = ?').get(kind) as { n: number };
  return r.n;
}

// ── Writes ──

export interface NewMicrosoftAccount {
  kind: MicrosoftAccountKind;
  email?: string | null;
  accountType?: MicrosoftAccountType | null;
  enabled?: boolean;
  connected?: boolean;
  accessToken?: string | null;
  refreshToken?: string | null;
  tokenExpiresAt?: number | null;
  grantedScopes?: string | null;
  enabledServices?: string | null;
  watchEmail?: boolean;
  sendEmail?: boolean;
  lastVerifiedAt?: string | null;
  id?: string;
  position?: number;
}

export function insertMicrosoftAccount(acc: NewMicrosoftAccount): MicrosoftAccount {
  const db = getDb();
  if (countMicrosoftAccounts(acc.kind) >= MAX_MS_ACCOUNTS_PER_KIND) {
    throw new Error(`Cannot add another ${acc.kind} Microsoft account: limit of ${MAX_MS_ACCOUNTS_PER_KIND} reached.`);
  }
  const position = acc.position ?? nextPosition(acc.kind);
  const id = acc.id ?? crypto.randomUUID();
  db.prepare(`
    INSERT INTO microsoft_accounts
      (id, kind, position, email, account_type, enabled, connected, access_token, refresh_token,
       token_expires_at, granted_scopes, enabled_services, watch_email, send_email, last_verified_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, acc.kind, position, acc.email ?? null, acc.accountType ?? null,
    acc.enabled === false ? 0 : 1,
    acc.connected ? 1 : 0,
    // Encode point 1 of 2 (the other is ENCODE): the INSERT column list.
    sealSecretColumn(acc.accessToken ?? null), sealSecretColumn(acc.refreshToken ?? null),
    acc.tokenExpiresAt ?? null,
    acc.grantedScopes ?? null, acc.enabledServices ?? null,
    acc.watchEmail ? 1 : 0, acc.sendEmail ? 1 : 0, acc.lastVerifiedAt ?? null,
  );
  bumpToolConfigGeneration(); // connect/add widens the tool surface
  return getMicrosoftAccount(id)!;
}

function nextPosition(kind: MicrosoftAccountKind): number {
  const r = getDb()
    .prepare('SELECT COALESCE(MAX(position), 0) AS m FROM microsoft_accounts WHERE kind = ?')
    .get(kind) as { m: number };
  return r.m + 1;
}

const COLUMN: Record<string, string> = {
  email: 'email', accountType: 'account_type', enabled: 'enabled', connected: 'connected',
  accessToken: 'access_token', refreshToken: 'refresh_token',
  tokenExpiresAt: 'token_expires_at', grantedScopes: 'granted_scopes',
  enabledServices: 'enabled_services', watchEmail: 'watch_email',
  sendEmail: 'send_email', lastVerifiedAt: 'last_verified_at',
  graphUserId: 'graph_user_id', tenantId: 'tenant_id',
};
/** No `?? null` in these encoders: db/patch.ts drops undefined keys before any encoder runs,
 *  so a failed lookup can never write NULL over a stored value. */
const ENCODE: Record<string, (v: unknown) => unknown> = {
  email: v => v, accountType: v => v,
  enabled: v => (v ? 1 : 0), connected: v => (v ? 1 : 0),
  // Encode point 2 of 2: the partial-update map (no `?? null`, see above).
  accessToken: v => sealSecretColumn(v as string | null),
  refreshToken: v => sealSecretColumn(v as string | null),
  tokenExpiresAt: v => v, grantedScopes: v => v,
  enabledServices: v => v, watchEmail: v => (v ? 1 : 0),
  sendEmail: v => (v ? 1 : 0), lastVerifiedAt: v => v,
  graphUserId: v => v, tenantId: v => v,
};

export function updateMicrosoftAccount(id: string, patch: Partial<Omit<MicrosoftAccount, 'id' | 'kind' | 'position'>>): void {
  const { sets, values } = patchAssignments(patch, {
    column: key => (ENCODE[key] ? COLUMN[key] : undefined),
    encode: (key, value) => ENCODE[key](value),
  });
  if (!sets.length) return;
  sets.push("updated_at = datetime('now')");
  values.push(id);
  getDb().prepare(`UPDATE microsoft_accounts SET ${sets.join(', ')} WHERE id = ?`).run(...values);
  bumpToolConfigGeneration(); // connected flag / enabledServices edits change the surface
  // A restored sign-in, or a disconnect (which nulls the token), ends the "connection expired" card.
  if (patch.connected === true || patch.refreshToken === null) signInRestored('microsoft_accounts', id);
  reconcileWatcherCards(); // an unwatched account's watcher card ends
}

/** Records that this account's sign-in expired; the words feed the card the owner sees. */
export const noteMicrosoftSignInExpired = (id: string, words: string): void => noteSignInExpired('microsoft_accounts', id, words);

export function deleteMicrosoftAccount(id: string): void {
  accountRemoved('microsoft_accounts', id); // the cards it is the subject of end, live
  getDb().prepare('DELETE FROM microsoft_accounts WHERE id = ?').run(id);
  reconcileWatcherCards();
  bumpToolConfigGeneration(); // removing an account narrows the surface
}

// ── One-time seed from legacy config keys ──

export function seedMicrosoftAccountsFromConfig(): void {
  for (const kind of ['agent', 'user'] as const) {
    if (getPrimaryMicrosoftAccount(kind)) continue;
    const p = kind === 'agent' ? 'ms_' : 'ms_user_';
    const accessToken = getConfigValue(`${p}access_token`);
    const refreshToken = getConfigValue(`${p}refresh_token`);
    const connected = getConfigValue(`${p}connected`) === 'true';
    const email = getConfigValue(`${p}account_email`);
    if (!accessToken && !refreshToken && !connected && !email) continue;

    const watchRaw = getConfigValue(`${p}watch_email`);
    const sendRaw = getConfigValue(`${p}send_email`);
    const expRaw = getConfigValue(`${p}token_expires_at`);

    insertMicrosoftAccount({
      id: kind,
      kind,
      position: 1,
      email,
      accountType: (getConfigValue(`${p}account_type`) as MicrosoftAccountType | null) ?? null,
      enabled: getConfigValue(`${p}enabled`) === 'true',
      connected,
      accessToken,
      refreshToken,
      tokenExpiresAt: expRaw ? parseInt(expRaw, 10) : null,
      grantedScopes: getConfigValue(`${p}granted_scopes`),
      enabledServices: getConfigValue(`${p}enabled_services`),
      watchEmail: watchRaw !== null ? watchRaw === 'true' : kind === 'agent',
      sendEmail: sendRaw !== null ? sendRaw === 'true' : kind === 'agent',
      lastVerifiedAt: getConfigValue(`${p}last_verified_at`),
    });
    logger.info('Seeded Microsoft account from legacy config', { kind, email: email ?? null, connected });
  }
}
