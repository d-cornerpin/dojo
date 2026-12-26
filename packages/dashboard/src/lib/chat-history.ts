import type { DisplayMessageInput, Message } from '@dojo/shared';
import { classifyMessageForDisplay, formatForPlainTextChannel, stripAttachmentTags, stripInboundChannelMarker } from '@dojo/shared';
import { withoutFence } from './channel-display';
import { parseMessageContent } from './message-content';
import { stripVoiceMarkers } from './voice-markers';

/** One mapping from a stored message to what the chat draws. */
export const toMessage = (m: Message) => ({
  id: m.id,
  role: m.role,
  content: m.content,
  createdAt: m.createdAt,
  modelId: m.modelId,
  attachments: m.attachments,
  source: m.source ?? null,
  origin: m.origin,
  inboundMeta: m.inboundMeta ?? null,
  conversationId: m.conversationId,
  displayKind: m.displayKind ?? null,
  reasoningContent: m.reasoningContent ?? null,
  calledOff: m.calledOff,
});

/** A message as one run of plain words, for a line of a list; a link keeps its words only. */
export const plainWords = (text: string): string =>
  formatForPlainTextChannel(stripVoiceMarkers(text).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')).replace(/\s+/g, ' ');

/** The last two things the owner and the agent said to each other in these rows; nothing said to or by anyone else. */
export function lastWords(rows: Message[]): Array<{ id: string; mine: boolean; words: string }> {
  const others = new Set(rows.filter((m) => m.origin?.kind === 'user' && m.origin.relation !== 'owner').map((m) => m.conversationId ?? m.id));
  return rows
    .filter((m) => {
      const { tier, kind } = classifyMessageForDisplay(m);
      return tier === 'user-visible' && (kind === 'user-text' || kind === 'agent-text') && !others.has(m.conversationId ?? m.id);
    })
    .map((m) => ({ id: m.id, mine: m.role === 'user', words: plainWords(m.role === 'user'
      ? stripAttachmentTags(stripInboundChannelMarker(withoutFence(m.content))) : parseMessageContent(m.content).text) }))
    .filter((m) => m.words)
    .slice(-2);
}

interface Row { id: string; isStreaming?: boolean; pending?: boolean }
const isLive = (m: Row) => !!m.isStreaming || !!m.pending;

/** The shown rows that stand above the newest page, or null when rows are missing between the two. */
export function rowsAbove<T extends Row>(shown: T[], page: T[]): T[] | null {
  const at = shown.findIndex((m) => m.id === page[0]?.id);
  if (at >= 0) return shown.slice(0, at);
  const oldest = shown.find((m) => !isLive(m));
  return oldest && page.some((m) => m.id === oldest.id) ? [] : null;
}

/** The chat after `saved` (rows in the server's order) was read. `asked` is what was shown when it was asked for:
 *  whatever changed or came since then stands. Of the rest, only what is not saved yet stays, below the saved rows. */
export function withSaved<T extends Row>(shown: T[], saved: T[], asked: T[], turnEnded: boolean): T[] {
  const before = new Set(asked);
  const now = new Map(shown.map((m) => [m.id, m]));
  const savedIds = new Set(saved.map((m) => m.id));
  return [
    ...saved.map((m) => {
      const cur = now.get(m.id);
      return cur && !isLive(cur) && !before.has(cur) ? cur : m;
    }),
    ...shown.filter((m) => !savedIds.has(m.id) && (!before.has(m) || m.pending || (m.isStreaming && !turnEnded))),
  ];
}

/**
 * A page can hold zero renderable rows when machine traffic sits on top, so keep fetching older
 * pages as a user scrolling up would until real conversation renders or history ends. It stops
 * on a real signal, never a page count. Returns null when the load is cancelled; caller drops it.
 */
export async function backfillUntilRenderable<T extends DisplayMessageInput & { id: string }>(
  first: T[],
  wordyMode: boolean,
  fetchOlder: (oldestId: string) => Promise<{ ok: boolean; data?: T[] }>,
  stillActive: () => boolean,
): Promise<T[] | null> {
  let loaded = first;
  const rendersInRegular = (m: T) =>
    m.role === 'system'
      ? false
      : (m.role !== 'user' && m.role !== 'assistant')
        ? false
        : classifyMessageForDisplay(m).tier === 'user-visible';
  const renderableCount = () => (wordyMode ? loaded.length : loaded.filter(rendersInRegular).length);
  const known = new Set(loaded.map((m) => m.id));
  while (renderableCount() < 15 && loaded.length > 0) {
    const oldest = loaded[0]?.id;
    if (!oldest) break;
    const older = await fetchOlder(oldest);
    if (!stillActive()) return null;
    if (!older.ok || !older.data || older.data.length === 0) break;
    const fresh = older.data.filter((m) => !known.has(m.id));
    if (fresh.length === 0) break;   // nothing new: history has ended as far as this server will say
    for (const m of fresh) known.add(m.id);
    loaded = [...fresh, ...loaded];
  }
  return loaded;
}
