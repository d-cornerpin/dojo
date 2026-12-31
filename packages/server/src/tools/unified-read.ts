// Unified read tools: one call enumerates EVERY connected, service-enabled account across both providers
// and both slots, fetches each in parallel (a failed account never sinks the call), merges, and labels every
// line by source. Coverage is the engine's job, so a narrow pick cannot give a silently incomplete answer.
// The per-account fetch helpers (google/tools-read.ts and the Microsoft mirrors) are reused, never duplicated.
// Import direction is one-way (this module -> providers): fetch helpers come via DYNAMIC import so there is
// no top-level cycle and the pure merge/dedup/render functions import without any provider in tests.

import type { ToolDefinition } from '../agent/tools/types.js';
import { registerConcurrency, registerMaxResultTokens } from '../agent/v2/classifiers/concurrency.js';
import { outsideSpan } from './external-content.js';
import { MORE_MAY_MATCH } from '../agent/tool-outcome.js';

// ── Pure types (no provider / DB / format-time dependency) ──

export type SlotWord = 'agent' | 'owner';

export interface UnifiedSource {
  /** Display name for the provider surface: Google/Microsoft (calendar) or Gmail/Outlook (mail). */
  providerLabel: string;
  slot: SlotWord;
  email: string;
  /** `${slot} ${providerLabel}`, the ambiguity key (email is only shown when a label maps to >1 account). */
  labelKey: string;
  /** On a calendar event's source: the id line that names the event there. */
  ref?: string;
}

export interface UnifiedCalendarItem {
  title: string;
  /** Instant ISO for a timed event, or the all-day date. Part of the merge key. */
  startISO: string;
  /** The provider's end, absent when it could not be read. */
  endISO?: string;
  /** Epoch ms for chronological sort (unparseable times sink to the end). */
  sortKey: number;
  allDay: boolean;
  location?: string;
  /** Preformatted, timezone-labeled display range (built by the executor). */
  when: string;
  source: UnifiedSource;
}

export interface MergedCalendarItem {
  title: string;
  startISO: string;
  endISO?: string;
  allDay: boolean;
  location?: string;
  when: string;
  /** One entry per distinct source that carries this same event (title, start, end and location). */
  sources: UnifiedSource[];
}

export interface UnifiedMailItem {
  id: string;
  from: string;
  subject: string;
  /** Preformatted, timezone-labeled date. */
  when: string;
  /** Epoch ms for most-recent-first sort. */
  sortKey: number;
  snippet: string;
  /** True only when the source reported the message as unread (Gmail search does not report read-state). */
  unread: boolean;
  source: UnifiedSource;
}

export interface AccountFailure {
  label: string;
  error: string;
  /** One calendar of an account whose others were read. */
  partial?: boolean;
}

// ── Pure helpers (unit-tested directly) ──

export function normalizeTitle(t: string): string {
  return (t ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Chronological (earliest first). Stable, non-mutating. */
export function mergeCalendarChronologically(items: UnifiedCalendarItem[]): UnifiedCalendarItem[] {
  return [...items].sort((a, b) => a.sortKey - b.sortKey);
}

/**
 * Collapse events that share title, start, end and location into one
 * line carrying every distinct source. Preserves first-seen order, so run this
 * on an already-chronological list to keep the merged agenda chronological.
 */
export function dedupCalendarItems(items: UnifiedCalendarItem[]): MergedCalendarItem[] {
  const order: string[] = [];
  const map = new Map<string, MergedCalendarItem>();
  for (const it of items) {
    const key = [normalizeTitle(it.title), it.startISO, it.endISO, normalizeTitle(it.location ?? '')].join('|');
    const existing = map.get(key);
    if (existing) {
      if (!existing.sources.some(s => s.labelKey === it.source.labelKey && s.email === it.source.email)) {
        existing.sources.push(it.source);
      }
    } else {
      map.set(key, {
        title: it.title,
        startISO: it.startISO,
        endISO: it.endISO,
        allDay: it.allDay,
        location: it.location,
        when: it.when,
        sources: [it.source],
      });
      order.push(key);
    }
  }
  return order.map(k => map.get(k)!);
}

/** Most-recent-first. Stable, non-mutating. */
export function mergeMailByRecency(items: UnifiedMailItem[]): UnifiedMailItem[] {
  return [...items].sort((a, b) => b.sortKey - a.sortKey);
}

/** A source label needs its email shown only when the SAME label covers >1 account. */
export function computeAmbiguousLabels(sources: UnifiedSource[]): Set<string> {
  const byLabel = new Map<string, Set<string>>();
  for (const s of sources) {
    if (!byLabel.has(s.labelKey)) byLabel.set(s.labelKey, new Set());
    byLabel.get(s.labelKey)!.add(s.email);
  }
  const ambiguous = new Set<string>();
  for (const [label, emails] of byLabel) {
    if (emails.size > 1) ambiguous.add(label);
  }
  return ambiguous;
}

export function formatSourceLabel(s: UnifiedSource, ambiguous: Set<string>): string {
  const base = `[${s.slot} ${s.providerLabel}]`;
  return ambiguous.has(s.labelKey) && s.email ? `${base} (${s.email})` : base;
}

function joinSourceLabels(sources: UnifiedSource[], ambiguous: Set<string>): string {
  const labels = sources.map(s => formatSourceLabel(s, ambiguous));
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `(on both ${labels[0]} and ${labels[1]})`;
  return `(on ${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]})`;
}

function renderCalendarLine(m: MergedCalendarItem, ambiguous: Set<string>): string {
  let line = `- ${m.title}\n  ${m.when}  ${joinSourceLabels(m.sources, ambiguous)}`;
  if (m.location) line += `\n  Location: ${m.location}`;
  for (const s of m.sources) {
    if (s.ref) line += `\n  ${s.ref}${m.sources.length > 1 ? ` ${formatSourceLabel(s, ambiguous)}` : ''}`;
  }
  return line;
}

function renderFailures(failures: AccountFailure[]): string[] {
  // A partial failure's label carries the calendar's name, which is outside text.
  const own = failures.some((f) => f.partial) ? ['could not read every calendar:'] : [];
  return own.concat(failures.map(f => (f.partial ? outsideSpan(`could not read ${f.label}: ${f.error}`) : `could not read ${f.label}: ${f.error}`)));
}

export function renderCalendarAgenda(
  merged: MergedCalendarItem[],
  ambiguous: Set<string>,
  failures: AccountFailure[],
  // `emptySurfaces`: connected calendars checked with nothing in this window, listed so "across N calendars"
  // is verifiable and empty is distinguishable from never-checked.
  opts: { days: number; accountCount: number; emptySurfaces?: UnifiedSource[] },
): string {
  const timed = merged.filter(m => !m.allDay);
  const allDay = merged.filter(m => m.allDay);
  const lines: string[] = [];
  lines.push(
    `Merged agenda (next ${opts.days} day(s)) across ${opts.accountCount} connected calendar${opts.accountCount === 1 ? '' : 's'}:`,
  );
  // The events are outside text (an invite is written by its sender); the headings,
  // the coverage lines and the failures are the platform's.
  if (timed.length > 0) {
    lines.push('');
    lines.push(timed.map((m) => outsideSpan(renderCalendarLine(m, ambiguous))).join('\n'));
  }
  if (allDay.length > 0) {
    lines.push('');
    lines.push('All-day:');
    lines.push(allDay.map((m) => outsideSpan(renderCalendarLine(m, ambiguous))).join('\n'));
  }
  if (timed.length === 0 && allDay.length === 0) {
    lines.push('');
    lines.push(failures.length === 0 ? 'No events on any connected calendar in this window.'
      : failures.filter(f => !f.partial).length < opts.accountCount ? 'No events in this window on the calendars that could be read.'
        : 'No calendar could be read, so whether there are events is unknown.');
  }
  const empty = opts.emptySurfaces ?? [];
  if (empty.length > 0) {
    lines.push('');
    lines.push(`Empty in this window: ${empty.map(s => formatSourceLabel(s, ambiguous)).join(', ')}`);
  }
  if (failures.length > 0) {
    lines.push('');
    lines.push(...renderFailures(failures));
  }
  return lines.join('\n');
}

export function renderEmailSearch(
  items: UnifiedMailItem[],
  ambiguous: Set<string>,
  failures: AccountFailure[],
  // `emptySurfaces`: connected mailboxes searched with no match, listed so "across N mailboxes" is
  // verifiable and empty is distinguishable from never-checked.
  opts: { query: string; accountCount: number; emptySurfaces?: UnifiedSource[]; capped?: UnifiedSource[]; limit?: number },
): string {
  const lines: string[] = [];
  lines.push(
    `Merged email search for "${opts.query}" across ${opts.accountCount} connected mailbox${opts.accountCount === 1 ? '' : 'es'}:`,
  );
  const capped = opts.capped ?? [];
  if (capped.length > 0) {
    lines.push(`${MORE_MAY_MATCH} in ${capped.map(s => formatSourceLabel(s, ambiguous)).join(', ')}: this search reads at most ${opts.limit} per mailbox. To see the rest, narrow the query (a sender, a specific phrase) or search again with a higher limit.`);
  }
  if (items.length > 0) {
    lines.push('');
    // The emails are outside text; the heading, coverage lines and failures are the platform's.
    lines.push(items.map((m) => {
      const label = formatSourceLabel(m.source, ambiguous);
      const unread = m.unread ? ' [UNREAD]' : '';
      const snip = m.snippet
        ? ` | ${m.snippet.length > 160 ? m.snippet.slice(0, 160) + '…' : m.snippet}`
        : '';
      return outsideSpan(`- ${label}${unread} ${m.when} | ${m.from}: ${m.subject}\n  ID: ${m.id}${snip}`);
    }).join('\n'));
  } else {
    lines.push('');
    lines.push(failures.length > 0 ? 'No readable matches.' : capped.length > 0 ? 'No match among the messages read.' : 'No matching email in any connected mailbox.');
  }
  const empty = opts.emptySurfaces ?? [];
  if (empty.length > 0) {
    lines.push('');
    lines.push(`Empty in this window: ${empty.map(s => formatSourceLabel(s, ambiguous)).join(', ')}`);
  }
  if (failures.length > 0) {
    lines.push('');
    lines.push(...renderFailures(failures));
  }
  return lines.join('\n');
}

// ── Narrow-tool DATA-floor helpers (pure; unit-tested directly) ──
// A narrow call touches ONE surface and advice to call the merged tool is ignored by weak models, so the floor
// is DATA: the narrow result carries what the OTHER surfaces hold. The fan-out feeding these renderers lives
// in the two orchestrators below.

export interface OtherCalendarRow {
  title: string;
  /** Preformatted, dated and timezone-labeled (from itemWhen). */
  when: string;
  source: UnifiedSource;
}

/**
 * "Also on other connected calendars" block appended to a NARROW agenda result. It accounts for every OTHER
 * calendar the fan-out touched: surfaces with events keep their data lines (capped at `cap`, overflow points
 * to the merged tool), checked-empty ones share one "Also checked, nothing in this window" line, and failed
 * ones are itemized as "could not check" so a failure never reads as checked-empty.
 * Returns '' only when there is no other surface at all. Pure.
 */
export function renderOtherCalendarsSection(
  rows: OtherCalendarRow[],
  ambiguous: Set<string>,
  opts: { emptySurfaces?: UnifiedSource[]; failed?: AccountFailure[]; cap?: number } = {},
): string {
  const cap = opts.cap ?? 6;
  const empty = opts.emptySurfaces ?? [];
  const failed = opts.failed ?? [];
  const lines: string[] = [];
  if (rows.length > 0) {
    lines.push('Also on other connected calendars (not shown above):');
    lines.push(rows.slice(0, cap).map((r) => outsideSpan(`- ${r.title}, ${r.when} ${formatSourceLabel(r.source, ambiguous)}${r.source.ref ? ` ${r.source.ref}` : ''}`)).join('\n'));
    if (rows.length > cap) lines.push('(call calendar_agenda for the fully merged view)');
  }
  if (empty.length > 0) {
    lines.push(`Also checked, nothing in this window: ${empty.map(s => formatSourceLabel(s, ambiguous)).join(', ')}`);
  }
  for (const f of failed) {
    const line = `could not check: ${f.label} (${f.error})`;
    lines.push(f.partial ? outsideSpan(line) : line);
  }
  return lines.join('\n');
}

export interface MailboxCount {
  source: UnifiedSource;
  count: number;
  /** True when the count hit the per-mailbox page limit, so the real total may be higher. */
  atLeast?: boolean;
}

/**
 * "Also matching / checked elsewhere" block for a NARROW mail search. Every OTHER mailbox queried is
 * accounted for: matches get a count on the "Also matching" line, checked-with-none are named on a
 * "No matches in" line, and failed queries are itemized as "could not check".
 * Returns '' only when there was no other mailbox at all. Pure.
 */
export function renderOtherMailboxesCount(
  counts: MailboxCount[],
  ambiguous: Set<string>,
  opts: { emptySurfaces?: UnifiedSource[]; failed?: AccountFailure[] } = {},
): string {
  const empty = opts.emptySurfaces ?? [];
  const failed = opts.failed ?? [];
  const nonzero = counts.filter(c => c.count > 0);
  const lines: string[] = [];
  if (nonzero.length > 0) {
    const parts = nonzero.map(c => `${c.count}${c.atLeast ? '+' : ''} in ${formatSourceLabel(c.source, ambiguous)}`);
    lines.push(`Also matching in other connected mailboxes: ${parts.join(', ')}. Call email_search to see them together.`);
  }
  if (empty.length > 0) {
    lines.push(`No matches in: ${empty.map(s => formatSourceLabel(s, ambiguous)).join(', ')}`);
  }
  for (const f of failed) {
    lines.push(`could not check: ${f.label} (${f.error})`);
  }
  return lines.join('\n');
}

// ── Account enumeration (runtime; touches the DB via dynamic import) ──

interface EnumeratedAccount {
  provider: 'google' | 'microsoft';
  accountId: string;
  source: UnifiedSource;
  /** Human label used in per-account failure lines. */
  label: string;
}

/** Every account with the service on that this agent may read (the account door, `access/workspace.ts`): the
 *  connected ones, and those whose sign-in ended, so their read fails and is named instead of being left out. */
async function enumerateAccounts(service: 'calendar' | 'mail', agentId: string): Promise<EnumeratedAccount[]> {
  const { listGoogleAccounts } = await import('../google/accounts.js');
  const { listMicrosoftAccounts } = await import('../microsoft/accounts.js');
  const { accountRefusal, serviceEnabled } = await import('../agent/access/workspace.js');
  const tool = { name: service === 'calendar' ? 'calendar_agenda' : 'email_search' };

  const googleService = service === 'calendar' ? 'calendar' : 'gmail';
  const msService = service === 'calendar' ? 'calendar' : 'outlook';
  const googleProvider = service === 'calendar' ? 'Google' : 'Gmail';
  const msProvider = service === 'calendar' ? 'Microsoft' : 'Outlook';
  const surface = service === 'calendar' ? 'calendar' : 'mailbox';

  const out: EnumeratedAccount[] = [];
  const make = (
    provider: 'google' | 'microsoft',
    accountId: string,
    kind: 'agent' | 'user',
    email: string | null,
    providerLabel: string,
  ): EnumeratedAccount => {
    const slot: SlotWord = kind === 'user' ? 'owner' : 'agent';
    const mail = email ?? '';
    return {
      provider,
      accountId,
      source: { providerLabel, slot, email: mail, labelKey: `${slot} ${providerLabel}` },
      label: `${slot} ${providerLabel} ${surface}${mail ? ` (${mail})` : ''}`,
    };
  };

  for (const kind of ['agent', 'user'] as const) {
    for (const a of listGoogleAccounts(kind)) {
      if ((a.connected || (a.enabled && a.email)) && serviceEnabled(a.enabledServices, googleService) && !accountRefusal(agentId, tool, 'google', { ...a, kind })) {
        out.push(make('google', a.id, kind, a.email, googleProvider));
      }
    }
    for (const a of listMicrosoftAccounts(kind)) {
      if ((a.connected || (a.enabled && a.email)) && serviceEnabled(a.enabledServices, msService) && !accountRefusal(agentId, tool, 'microsoft', { ...a, kind })) {
        out.push(make('microsoft', a.id, kind, a.email, msProvider));
      }
    }
  }
  return out;
}

// ── Executors ──

/** Keep items inside the last `days` days; `days <= 0` keeps all, and an unparseable date (0) is never hidden. */
function withinDays<T extends { dateSortMs: number }>(items: T[], days: number): T[] {
  if (!(days > 0)) return items;
  const cutoff = Date.now() - days * 86400000;
  return items.filter(it => it.dateSortMs === 0 || it.dateSortMs >= cutoff);
}

/**
 * Merged agenda across EVERY connected calendar (agent + owner, Google +
 * Microsoft). The `account` arg is intentionally ignored: this view spans all
 * accounts; the provider variants take a single account.
 */
export async function unifiedCalendarAgenda(
  args: Record<string, unknown>,
  agentId: string,
  agentName: string,
): Promise<string> {
  const days = (args.days as number) ?? 1;
  const { items, failures, sources, emptySurfaces } = await calendarItems(agentId, agentName, {
    days, tz: args.timezone as string | undefined, startDate: args.start_date as string | undefined,
  });
  if (sources.length === 0) {
    return 'No calendar is connected. Connect a Google or Microsoft account in Settings to see your agenda.';
  }
  return renderCalendarAgenda(items, computeAmbiguousLabels(sources), failures, { days, accountCount: sources.length, emptySurfaces });
}

/** One event's dated, timezone-labeled range, as every merged or "also elsewhere" line shows it. */
function itemWhen(
  formatRange: typeof import('../services/format-time.js').formatTimeRangeForAgent,
  it: { start: Date | null; end: Date | null; rawStart: string; rawEnd: string; allDay: boolean },
  tz: string,
): string {
  return it.start && it.end
    ? formatRange(it.start, it.end, { timezone: tz, allDay: it.allDay })
    : `${it.rawStart} to ${it.rawEnd} (could not parse)`;
}

/** Every connected calendar's items in the window, merged in time order: the one calendar reader for engine use. */
export async function calendarItems(
  agentId: string,
  agentName: string,
  opts: { days: number; tz?: string; startDate?: string },
): Promise<{ items: MergedCalendarItem[]; calendars: string[]; failures: AccountFailure[]; sources: UnifiedSource[]; emptySurfaces: UnifiedSource[] }> {
  const { days } = opts;
  const tz = opts.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  const { computeCalendarWindow } = await import('../services/calendar-window.js');
  const window = computeCalendarWindow({ days, timezone: opts.tz, start_date: opts.startDate });

  const accounts = await enumerateAccounts('calendar', agentId);
  if (accounts.length === 0) return { items: [], calendars: [], failures: [], sources: [], emptySurfaces: [] };

  const { fetchAgendaItemsForAccount } = await import('../google/tools-read.js');
  const { fetchAgendaItemsForAccountMs } = await import('../microsoft/tools-read.js');
  const { formatTimeRangeForAgent } = await import('../services/format-time.js');
  const { eventRef } = await import('../services/calendar-window.js');

  const failures: AccountFailure[] = [];
  const emptySurfaces: UnifiedSource[] = [];
  const collected: UnifiedCalendarItem[] = [];
  const calendars: string[] = [];

  // Fetch in parallel but classify in a second pass in enumeration order, so the empty-surface list is stable.
  const results = await Promise.all(
    accounts.map(async (acc) => {
      try {
        const res =
          acc.provider === 'google'
            ? await fetchAgendaItemsForAccount(acc.accountId, window, tz, agentId, agentName, { days })
            : await fetchAgendaItemsForAccountMs(acc.accountId, window, agentId, agentName, { days });
        return { acc, res };
      } catch (err) {
        return { acc, res: { ok: false as const, error: err instanceof Error ? err.message : String(err) } };
      }
    }),
  );

  for (const { acc, res } of results) {
    if (!res.ok) {
      failures.push({ label: acc.label, error: res.error });
      continue;
    }
    calendars.push(...res.calendars.map((name) => `${acc.label} "${name}"`));
    for (const u of res.unread) failures.push({ label: `${acc.label} "${u.name}"`, error: u.error, partial: true });
    if (res.items.length === 0) {
      if (res.unread.length === 0) emptySurfaces.push(acc.source); // checked, nothing in this window
      continue;
    }
    for (const it of res.items) {
      const when = itemWhen(formatTimeRangeForAgent, it, tz);
      const startISO = it.allDay ? it.rawStart.slice(0, 10) : it.start ? it.start.toISOString() : it.rawStart;
      const sortKey = it.start ? it.start.getTime() : Number.MAX_SAFE_INTEGER;
      collected.push({
        title: it.title,
        startISO,
        endISO: it.end ? it.end.toISOString() : undefined,
        sortKey,
        allDay: it.allDay,
        location: it.location,
        when,
        source: { ...acc.source, ref: eventRef(it) },
      });
    }
  }

  const items = dedupCalendarItems(mergeCalendarChronologically(collected));
  return { items, calendars, failures, sources: accounts.map((a) => a.source), emptySurfaces };
}

/** A mail that was sent and its conversation, as a watch keeps it. */
export interface SentMail { provider: 'google' | 'microsoft'; accountId: string; id: string; threadId: string; subject: string; sentAt: number }

/** The newest mail to `person` (with these subject words) sent from any mailbox this agent may read, and the mailboxes that could not be read. */
export async function lastMailTo(agentId: string, agentName: string, person: string, subject?: string): Promise<{ mail: SentMail; unread: string[] } | { error: string }> {
  const { searchMailForAccount } = await import('../google/tools-read.js');
  const { searchMailForAccountMs } = await import('../microsoft/tools-read.js');
  const words = subject?.toLowerCase().replace(/^(\s*(re|fwd?)\s*:)+/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const query = `to:${person}${words ? ` subject:(${words})` : ''}`;
  const failures: AccountFailure[] = [];
  const found: SentMail[] = [];
  const accounts = await enumerateAccounts('mail', agentId);
  if (accounts.length === 0) return { error: 'no mailbox is connected.' };
  for (const { provider, accountId, label } of accounts) {
    const res = provider === 'google' ? await searchMailForAccount(accountId, `in:sent ${query}`, 1, agentId, agentName)
      : await searchMailForAccountMs(accountId, query, 1, agentId, agentName, true);
    if (!res.ok || ('unfetched' in res && res.unfetched.length > 0)) failures.push({ label, error: res.ok ? 'the mail could not be read' : res.error });
    else for (const it of res.items) {
      const threadId = 'threadId' in it ? it.threadId : it.conversationId;
      if (threadId && it.dateSortMs) found.push({ provider, accountId, id: it.id, threadId, subject: it.subject, sentAt: it.dateSortMs });
    }
  }
  const mail = found.sort((a, b) => b.sentAt - a.sentAt)[0];
  const unread = renderFailures(failures);
  return mail ? { mail, unread } : { error: [`no sent mail to ${person}${words ? ` with "${words}" in the subject` : ''} was found.`, ...unread].join(' ') };
}

/** Everyone who wrote in a mail's conversation after it, or why it could not be read. */
export async function mailSince(agentId: string, agentName: string, mail: SentMail): Promise<{ ok: true; mails: Array<{ from: string; automatic: boolean }> } | { ok: false; error: string }> {
  const account = (await enumerateAccounts('mail', agentId)).find((a) => a.provider === mail.provider && a.accountId === mail.accountId);
  if (!account) return { ok: false, error: 'the mailbox it was sent from is not connected' };
  const { readGmailThread } = await import('../google/gmail-search.js');
  const { readOutlookThread } = await import('../microsoft/outlook-conversation.js');
  const r = await (mail.provider === 'google' ? readGmailThread : readOutlookThread)(mail.threadId, { agentId, agentName, slot: mail.accountId });
  if (!r.ok) return { ok: false, error: `${account.label}: ${r.error}` };
  const { isAutomaticMail } = await import('../services/mail-inbound-facts.js');
  return { ok: true, mails: r.mails.filter((m) => m.at > mail.sentAt && m.id !== mail.id).map((m) => ({ from: m.from, automatic: isAutomaticMail(m.headers) !== null })) };
}

/**
 * Search EVERY connected mailbox at once (agent + owner, Gmail + Outlook). The
 * `days` bound is applied per-mailbox (Gmail via `newer_than`), `limit` caps
 * results per mailbox.
 */
export async function unifiedEmailSearch(
  args: Record<string, unknown>,
  agentId: string,
  agentName: string,
): Promise<string> {
  const query = (args.query as string | undefined)?.trim();
  if (!query) return 'Error: email_search requires a non-empty `query`.';
  const days = (args.days as number) ?? 30;
  const limit = (args.limit as number) ?? 5;

  const accounts = await enumerateAccounts('mail', agentId);
  if (accounts.length === 0) {
    return 'No mailbox is connected. Connect a Gmail or Outlook account in Settings to search your email.';
  }

  const { searchMailForAccount } = await import('../google/tools-read.js');
  const { searchMailForAccountMs } = await import('../microsoft/tools-read.js');

  const failures: AccountFailure[] = [];
  const emptySurfaces: UnifiedSource[] = [];
  const collected: UnifiedMailItem[] = [];
  const capped: UnifiedSource[] = [];

  // Fetch in parallel; classify in a second pass in enumeration order so the empty-surface list is stable.
  const results = await Promise.all(
    accounts.map(async (acc) => {
      try {
        if (acc.provider === 'google') {
          // Gmail understands `newer_than:Nd` as a recency bound in the query.
          const gq = days > 0 ? `${query} newer_than:${days}d` : query;
          const res = await searchMailForAccount(acc.accountId, gq, limit, agentId, agentName);
          return { acc, res: res.ok ? { ok: true as const, items: res.items, unfetched: res.unfetched, more: !!res.nextPageToken } : res };
        }
        const res = await searchMailForAccountMs(acc.accountId, query, limit, agentId, agentName);
        // Outlook search takes no date bound: apply `days` here (0 = unparseable date, kept).
        return { acc, res: res.ok ? { ok: true as const, items: withinDays(res.items, days), more: res.items.length >= limit } : res };
      } catch (err) {
        return { acc, res: { ok: false as const, error: err instanceof Error ? err.message : String(err) } };
      }
    }),
  );

  for (const { acc, res } of results) {
    if (!res.ok) {
      failures.push({ label: acc.label, error: res.error });
      continue;
    }
    const unread = 'unfetched' in res ? (res.unfetched?.length ?? 0) : 0;
    // Gmail names a next page; for Outlook a full page, counted before the date filter, is the only sign.
    if (res.more) capped.push(acc.source);
    if (unread > 0) failures.push({ label: acc.label, error: `${unread} of ${unread + res.items.length} matching messages could not be read (Gmail refused the detail fetch); results from this mailbox are incomplete` });
    else if (res.items.length === 0) {
      if (!res.more) emptySurfaces.push(acc.source); // searched, matched nothing
      continue;
    }
    for (const it of res.items) {
      collected.push({
        id: it.id,
        from: it.from,
        subject: it.subject,
        when: it.dateDisplay,
        sortKey: it.dateSortMs,
        snippet: it.snippet,
        unread: it.read === false,
        source: acc.source,
      });
    }
  }

  return renderEmailSearch(mergeMailByRecency(collected), computeAmbiguousLabels(accounts.map(a => a.source)), failures, { query, accountCount: accounts.length, emptySurfaces, capped, limit });
}

// ── Narrow-tool DATA-floor orchestrators (impure; fan out over OTHER surfaces) ──
// Called by the narrow cases in the provider files via dynamic import (keeps the static graph one-way). They
// reuse the merged executors' enumeration and fetch helpers, excluding the account already read. Each fetch
// runs in parallel and its failure is caught and reported as "could not check", so a narrow answer is never
// sunk or delayed by another surface.

/**
 * Compact "also on other calendars" block for a NARROW agenda read. `exclude` is the account the narrow tool
 * already rendered (provider + row id); every OTHER calendar is fetched for the SAME window in parallel and
 * accounted for (events, checked-empty, could not check). Returns '' when there is no other calendar.
 */
export async function otherCalendarsAgendaSection(
  exclude: { provider: 'google' | 'microsoft'; accountId: string },
  window: { startISO: string; endISO: string; anchored: boolean },
  tz: string,
  days: number,
  agentId: string,
  agentName: string,
): Promise<string> {
  const all = await enumerateAccounts('calendar', agentId);
  const accounts = all.filter(
    a => !(a.provider === exclude.provider && a.accountId === exclude.accountId),
  );
  if (accounts.length === 0) return '';

  const { fetchAgendaItemsForAccount } = await import('../google/tools-read.js');
  const { fetchAgendaItemsForAccountMs } = await import('../microsoft/tools-read.js');
  const { formatTimeRangeForAgent } = await import('../services/format-time.js');
  const { eventRef } = await import('../services/calendar-window.js');

  const results = await Promise.all(
    accounts.map(async (acc) => {
      try {
        const res =
          acc.provider === 'google'
            ? await fetchAgendaItemsForAccount(acc.accountId, window, tz, agentId, agentName, { days })
            : await fetchAgendaItemsForAccountMs(acc.accountId, window, agentId, agentName, { days });
        return { acc, res };
      } catch (err) {
        return { acc, res: { ok: false as const, error: err instanceof Error ? err.message : String(err) } };
      }
    }),
  );

  const collected: Array<{ row: OtherCalendarRow; sortKey: number }> = [];
  const emptySurfaces: UnifiedSource[] = [];
  const failed: AccountFailure[] = [];
  for (const { acc, res } of results) {
    if (!res.ok) {
      failed.push({ label: acc.label, error: res.error });
      continue;
    }
    for (const u of res.unread) failed.push({ label: `${acc.label} "${u.name}"`, error: u.error, partial: true });
    if (res.items.length === 0) {
      if (res.unread.length === 0) emptySurfaces.push(acc.source);
      continue;
    }
    for (const it of res.items) {
      collected.push({
        row: { title: it.title, when: itemWhen(formatTimeRangeForAgent, it, tz), source: { ...acc.source, ref: eventRef(it) } },
        sortKey: it.start ? it.start.getTime() : Number.MAX_SAFE_INTEGER,
      });
    }
  }

  collected.sort((a, b) => a.sortKey - b.sortKey);
  // Ambiguity spans ALL surfaces (the one already read included) so two accounts in a slot still differ by email.
  const ambiguous = computeAmbiguousLabels(all.map(a => a.source));
  const section = renderOtherCalendarsSection(collected.map(c => c.row), ambiguous, { emptySurfaces, failed });
  return section ? `\n\n${section}` : '';
}

/**
 * "Also matching / checked in other mailboxes" block for a NARROW mail search: the SAME query against every
 * OTHER mailbox (small per-mailbox cap), accounting for matches, checked-with-none and failed ones.
 * `days > 0` applies a Gmail recency bound; 0 mirrors an unbounded narrow search. Returns '' when none.
 */
export async function otherMailboxesCountSection(
  exclude: { provider: 'google' | 'microsoft'; accountId: string },
  query: string,
  days: number,
  agentId: string,
  agentName: string,
): Promise<string> {
  const all = await enumerateAccounts('mail', agentId);
  const accounts = all.filter(
    a => !(a.provider === exclude.provider && a.accountId === exclude.accountId),
  );
  if (accounts.length === 0) return '';

  const { searchMailForAccount } = await import('../google/tools-read.js');
  const { searchMailForAccountMs } = await import('../microsoft/tools-read.js');
  const perMailboxLimit = 5;

  const results = await Promise.all(
    accounts.map(async (acc) => {
      try {
        if (acc.provider === 'google') {
          const gq = days > 0 ? `${query} newer_than:${days}d` : query;
          const res = await searchMailForAccount(acc.accountId, gq, perMailboxLimit, agentId, agentName);
          return { acc, count: res.ok ? res.total : null, error: res.ok ? null : res.error };
        }
        const res = await searchMailForAccountMs(acc.accountId, query, perMailboxLimit, agentId, agentName);
        return { acc, count: res.ok ? withinDays(res.items, days).length : null, error: res.ok ? null : res.error };
      } catch (err) {
        return { acc, count: null, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );

  const counts: MailboxCount[] = [];
  const emptySurfaces: UnifiedSource[] = [];
  const failed: AccountFailure[] = [];
  for (const r of results) {
    if (r.count === null) {
      failed.push({ label: r.acc.label, error: r.error ?? 'unknown error' });
      continue;
    }
    if (r.count > 0) counts.push({ source: r.acc.source, count: r.count, atLeast: r.count >= perMailboxLimit });
    else emptySurfaces.push(r.acc.source);
  }

  // Ambiguity spans ALL surfaces (the one already read included) so two accounts in a slot still differ by email.
  const ambiguous = computeAmbiguousLabels(all.map(a => a.source));
  const line = renderOtherMailboxesCount(counts, ambiguous, { emptySurfaces, failed });
  return line ? `\n\n${line}` : '';
}

// ── Tool surface ──

export const EMAIL_SEARCH_TOOL: ToolDefinition = {
  name: 'email_search',
  description:
    "[DEFAULT for any 'my email / check email for X' ask] Search EVERY connected mailbox at once (agent + owner, Gmail + Outlook), results labeled by source and merged most-recent-first. Use gmail_search / outlook_search / user_gmail_search / user_outlook_search only when the user names one specific mailbox. There is no `account` parameter here (the merged view spans every mailbox); the per-mailbox tools take one.",
  effects: [],
  // An explicit NEGATIVE advertisement: this tool says it has no `account` parameter (the merged view spans
  // every mailbox), because the four Google and Microsoft families have one, injected at module load.
  advertisedNotDeclared: {
    account: 'named only to say it does NOT exist on this merged view, an explicit negative advertisement distinguishing it from the per-mailbox tools that do take it',
  },
  input_schema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'What to search for across all mailboxes (sender, subject keyword, or phrase).',
      },
      days: {
        type: 'number',
        description: 'How far back to search, in days (default 30); 0 searches the whole mailbox. Applied as a per-mailbox recency bound.',
      },
      limit: {
        type: 'number',
        description: 'Max results per mailbox (default 5). Total results scale with the number of connected mailboxes.',
      },
    },
    required: ['query'],
  },
  concurrency: 'safe',
  maxResultTokens: 6000,
};

export const unifiedToolDefinitions: ToolDefinition[] = [EMAIL_SEARCH_TOOL];

// Register with the v2 partitioner / cap registry at module load (same path the
// Google/Microsoft tool files use). email_search is a pure read, safe to run in
// the same parallel batch as the other read tools.
registerConcurrency('email_search', 'safe');
registerMaxResultTokens('email_search', 6000);
