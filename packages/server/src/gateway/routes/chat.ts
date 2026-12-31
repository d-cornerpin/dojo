import { Hono } from 'hono';
import { resolveOrCreateConversation } from '../../memory/conversations.js';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../../db/connection.js';
import { SendMessageSchema } from '../../config/schema.js';
import { createLogger } from '../../logger.js';
import { getAgentRuntime } from '../../agent/runtime.js';
import { queueEmbedding, refreshEmbedding } from '../../memory/embeddings.js';
import { extendInboundMessage, insertInboundMessageIfAbsent } from '../../work/ask-title.js';
import { takeBack } from '../../work/call-off.js';
import { askIdForMessage } from '../../work/store.js';
import { standing } from '../../agent/v2/work-lineage.js';
import { nextOwed } from '../../agent/v2/owed.js';
import { activeRuns, dropQueuedWake } from '../../agent/shared-state.js';
import { resetSession } from '../../agent/reset-session.js';
import { broadcast } from '../ws.js';
import { buildContentWithAttachments, type UploadedFile } from '../upload-store.js';
import type { Message } from '@dojo/shared';
import { deriveOrigin, legacyOriginInputs, parseInboundChannel, stripAttachmentTags, stripMoodMarker, stripSourceEnvelope, unfenceExternal } from '@dojo/shared';
import { redactText } from '../../inspect/redact.js';
import { WORK_ORDER_INTENTS } from '../../memory/store.js';
import { unreadSpokenMessage } from '../../memory/served-ask.js';
import { replyReference } from '../../memory/reply-reference.js';
import { activityChanged } from '../../services/activity.js';
import { invalidBody } from './route-failure.js';

const logger = createLogger('chat-routes');

const chatRouter = new Hono();

export interface SubmitUserMessageResult {
  ok: boolean;
  error?: string;
  messageId?: string;
  status?: number;
}

/** Sends a person's stored message to the page; the send fills in the row's own time and words. */
function showUserMessage(m: Pick<Message, 'id' | 'agentId' | 'content' | 'attachments' | 'source' | 'inboundMeta' | 'conversationId'>): void {
  broadcast({
    type: 'chat:message', agentId: m.agentId,
    message: { ...m, role: 'user', tokenCount: null, modelId: null, cost: null, latencyMs: null, createdAt: new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, '') },
  });
}

/** Adds the next spoken piece to the message `messageId`, in place, when `unreadSpokenMessage` finds it unread; false when
 *  it does not. `join` makes the whole of the words so far. */
export function joinSpokenMessage(agentId: string, messageId: string, join: (soFar: string) => string): boolean {
  const open = unreadSpokenMessage(agentId, messageId);
  if (!open) return false;
  const { conversationId, inboundMeta } = open;
  const content = join(open.content);
  extendInboundMessage({ id: messageId, agentId, role: 'user', content, channel: 'voice', senderId: 'owner', authorized: true, inboundMeta, conversationId });
  showUserMessage({ id: messageId, agentId, content, source: 'voice', inboundMeta, conversationId });
  refreshEmbedding('message', messageId, agentId, content);
  // A running turn reads the whole message, or it waits for its own; one the agent is not at work on is served now.
  if (!activeRuns.has(agentId)) void getAgentRuntime().handleMessage(agentId, content).catch((err: unknown) => logger.error('Agent runtime error', { agentId, error: String(err) }, agentId));
  return true;
}

/** Core path for posting a user message to an agent (chat HTTP route and voice session). */
export async function submitUserMessage(
  agentId: string,
  content: string,
  attachments?: UploadedFile[],
  source?: 'voice' | null,
  clientId?: string,   // the sender's own id for this send: a resend of it is answered, not stored or run again
  replyTo?: string,    // the message this one answers
): Promise<SubmitUserMessageResult> {
  if (!content || typeof content !== 'string' || content.trim().length === 0) {
    return { ok: false, error: 'Message content is required', status: 400 };
  }

  // Guard the attachment shape for every caller (voice bypasses the route's schema) before any DB write.
  if (attachments && attachments.length > 0) {
    const bad = attachments.some(
      (a) => !a
        || typeof a.path !== 'string' || a.path.length === 0
        || typeof a.filename !== 'string' || a.filename.length === 0
        || typeof a.fileId !== 'string' || a.fileId.length === 0
        || typeof a.size !== 'number' || !Number.isFinite(a.size),
    );
    if (bad) return { ok: false, error: 'Invalid attachment: missing file path or metadata', status: 400 };
  }

  const db = getDb();
  const agent = db.prepare('SELECT id, status FROM agents WHERE id = ?').get(agentId) as { id: string; status: string } | undefined;

  if (!agent) return { ok: false, error: 'Agent not found', status: 404 };

  const messageId = clientId ?? uuidv4();
  const stored = db.prepare('SELECT agent_id, role FROM messages WHERE id = ?').get(messageId) as { agent_id: string; role: string } | undefined;
  if (stored) {
    return stored.agent_id === agentId && stored.role === 'user'
      ? { ok: true, messageId }
      : { ok: false, error: 'That message id is already in use', status: 400 };
  }
  if (agent.status === 'terminated') return { ok: false, error: 'Agent is terminated', status: 400 };

  const reply = replyTo ? replyReference(agentId, replyTo) : undefined;
  if (reply === null) return { ok: false, error: 'The message you are replying to cannot be answered in this chat.', status: 400 };

  let modelContent = content;
  if (attachments && attachments.length > 0) {
    modelContent = buildContentWithAttachments(content, attachments);
  }

  // Stamp structured origin on dashboard (non-voice) owner messages, so a pasted marker (`[A2A:...]`,
  // `[SOURCE: SCHEDULER]`) cannot make deriveOrigin reclassify the message and hide it. Voice has its own path.
  const dashMeta = source === 'voice' && !reply
    ? null
    : JSON.stringify({ channel: source === 'voice' ? 'voice' : 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner', replyTo: reply });
  // The one channel this ingest is on, used for both the conversation identity and the row's `channel` stamp.
  const inboundChannel = source === 'voice' ? 'voice' : 'dashboard';
  const conversationId = resolveOrCreateConversation(agentId, {
    channel: inboundChannel, provider: null, counterpartyId: 'owner', threadRoot: null,
  });
  // Routing facts are stamped IN the insert, so the row is never briefly unstamped.
  insertInboundMessageIfAbsent({
    id: messageId,
    agentId,
    role: 'user',
    content: modelContent,
    attachments: attachments ? JSON.stringify(attachments) : null,
    channel: inboundChannel,
    senderId: 'owner',
    authorized: true,
    inboundMeta: dashMeta,
    conversationId,
  });

  logger.info('User message persisted', { agentId, messageId, attachmentCount: attachments?.length ?? 0 }, agentId);

  showUserMessage({ id: messageId, agentId, content: modelContent, attachments, source: source ?? null, inboundMeta: dashMeta, conversationId });

  if (reply) activityChanged();

  queueEmbedding('message', messageId, agentId, content);

  // A dashboard message does not flip presence; the reply binding (`agent/v2/reply-destination.ts`) answers it.

  // Deliberately do NOT preempt the running turn: an abort lands after the turn committed side effects and
  // before it marks its work served, so the retry redid that work. handleMessage's activeRuns guard queues
  // this message as a pending wakeup and the end-of-turn drain serves it next. Stop is the explicit stopAgent.

  const runtime = getAgentRuntime();
  runtime.handleMessage(agentId, modelContent).catch((err) => {
    logger.error('Agent runtime error', {
      agentId,
      error: err instanceof Error ? err.message : String(err),
    }, agentId);
  });

  return { ok: true, messageId };
}

chatRouter.post('/:agentId/messages', async (c) => {
  const agentId = c.req.param('agentId');
  const body = await c.req.json().catch(() => null);

  // Untrusted body (attachment pointers are persisted and handed to file_read): validate, 400 before any write.
  const parsed = SendMessageSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(invalidBody(parsed.error), 400);
  }

  const result = await submitUserMessage(agentId, parsed.data.content, parsed.data.attachments, null, parsed.data.id, parsed.data.replyTo);
  if (!result.ok) {
    return c.json({ ok: false, error: result.error }, (result.status ?? 400) as 400 | 404);
  }
  return c.json({ ok: true, data: { messageId: result.messageId } });
});

// The owner takes back a message that is still waiting: once nothing is owed, no empty turn starts (as Stop's own step).
chatRouter.post('/:agentId/messages/:messageId/take-back', (c) => {
  const agentId = c.req.param('agentId');
  const messageId = c.req.param('messageId');
  const result = takeBack(agentId, messageId);
  if (result === 'taken-back') {
    if (nextOwed(agentId).length === 0) dropQueuedWake(agentId);
    return c.json({ ok: true, data: { messageId } });
  }
  if (result === 'started') {
    return c.json({ ok: false, error: 'The agent has already started on this message, so it can no longer be taken back.' }, 409);
  }
  return c.json({ ok: false, error: 'Message not found' }, 404);
});

chatRouter.get('/:agentId/messages', (c) => {
  const agentId = c.req.param('agentId');
  const limit = Math.max(1, Math.min(parseInt(c.req.query('limit') ?? '50', 10) || 50, 200));
  const before = c.req.query('before'); // cursor: message ID for pagination
  // Wordy is a client render mode, not a served set.

  const db = getDb();

  const agent = db.prepare('SELECT id FROM agents WHERE id = ?').get(agentId);
  if (!agent) {
    return c.json({ ok: false, error: 'Agent not found' }, 404);
  }

  let rows: Array<Record<string, unknown>>;

  // Filter out legacy stop marker rows (the marker is now injected only at context-assembly time).
  const STOP_MARKER_FILTER = "content NOT LIKE '[STOPPED BY USER]%'";

  // `retired_at` is display suppression only: it hides legacy pre-cutover inter-agent rows. `lane` is whose
  // traffic this is. They answer different questions, so both predicates stay.
  const RETIRED_FILTER = 'retired_at IS NULL';

  // The fail-closed human surface: `chat_messages` is exactly these two predicates, and a service agent's work order
  // joins it, which the client shows in wordy mode only. Inter-agent output is served by `GET /api/interagent/:agentId`.
  const OWNER_LANE_FILTER = `(lane = 'owner' OR origin_intent IN (${[...WORK_ORDER_INTENTS].map((i) => `'${i}'`).join(', ')}))`;

  // Serving contract: `messages` is the conversation; the client renders visible rows in regular mode and
  // everything in wordy mode. Do not filter the served set by display tier: it broke raw-row pagination.
  if (before) {
    // The cursor is the strictly-monotonic insertion key: a `created_at <` cursor could skip a same-second sibling.
    const cursorMsg = db.prepare('SELECT seq AS rowid FROM messages WHERE id = ?').get(before) as { rowid: number } | undefined;
    if (!cursorMsg) {
      return c.json({ ok: false, error: 'Invalid cursor message ID' }, 400);
    }

    rows = db.prepare(`
      SELECT *, datetime(created_at/1000,'unixepoch') AS created_at FROM messages
      WHERE agent_id = ? AND rowid < ? AND ${STOP_MARKER_FILTER} AND ${RETIRED_FILTER}
        AND ${OWNER_LANE_FILTER}
      ORDER BY rowid DESC
      LIMIT ?
    `).all(agentId, cursorMsg.rowid, limit) as Array<Record<string, unknown>>;
  } else {
    rows = db.prepare(`
      SELECT *, datetime(created_at/1000,'unixepoch') AS created_at FROM messages
      WHERE agent_id = ? AND ${STOP_MARKER_FILTER} AND ${RETIRED_FILTER}
        AND ${OWNER_LANE_FILTER}
      ORDER BY rowid DESC
      LIMIT ?
    `).all(agentId, limit) as Array<Record<string, unknown>>;
  }

  rows.reverse();

  const messages: Message[] = rows.map(rowToMessage);
  return c.json({ ok: true, data: messages });
});

/** The owner's clock, to the minute: `YYYY-MM-DD HH:MM`. The export dates its lines with it. */
function localStamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// GET /:agentId/export.txt: the owner's conversation with one agent, as a plain text download. It holds the
// owner lane (his messages, the agent's answers and what contacts wrote to the agent), secrets blanked, and
// reads the rows one at a time (a long history is 20 MB).
chatRouter.get('/:agentId/export.txt', (c) => {
  const agentId = c.req.param('agentId');
  const db = getDb();

  const agent = db.prepare('SELECT id, name FROM agents WHERE id = ?').get(agentId) as { id: string; name: string } | undefined;
  if (!agent) {
    return c.json({ ok: false, error: 'Agent not found' }, 404);
  }

  const lines: string[] = [];
  for (const row of db.prepare(`
    SELECT role, content, created_at FROM messages
    WHERE agent_id = ? AND lane = 'owner' AND retired_at IS NULL
      AND display_kind IN ('user-text', 'agent-text')
    ORDER BY rowid
  `).iterate(agentId) as IterableIterator<{ role: string; content: string; created_at: number }>) {
    const text = redactText(unfenceExternal(stripAttachmentTags(stripSourceEnvelope(stripMoodMarker(row.content)))), [agentId]);
    const who = row.role === 'user' ? parseInboundChannel(row.content)?.sender ?? 'You' : agent.name;
    lines.push(`[${localStamp(new Date(row.created_at))}] ${who}: ${text}`);
  }

  // A header must stay plain ASCII, so anything but letters, digits, `-` and `_` in a name becomes `-`.
  const name = agent.name.replace(/[^A-Za-z0-9_-]/g, '-');
  return c.body(lines.join('\n'), 200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Disposition': `attachment; filename="${name}-conversation-${localStamp(new Date()).slice(0, 10)}.txt"`,
  });
});

function rowToMessage(row: Record<string, unknown>): Message {
  return {
    id: row.id as string,
    agentId: row.agent_id as string,
    role: row.role as Message['role'],
    content: row.content as string,
    tokenCount: row.token_count as number | null,
    modelId: row.model_id as string | null,
    cost: row.cost as number | null,
    latencyMs: row.latency_ms as number | null,
    createdAt: row.created_at as string,
    reasoningContent: (row.reasoning_content as string | null) ?? null,
    // Served so a reloaded browser renders the engine's turn-end re-classification of non-answer bubbles
    // (one column moves; `content` is untouched). Not a filter: the client decides what to draw.
    displayKind: (row.display_kind as Message['displayKind']) ?? null,
    attachments: row.attachments ? JSON.parse(row.attachments as string) : undefined,
    // The stored routing record: the page reads the sender's name and the mailbox from it, as on a live frame.
    inboundMeta: (row.inbound_meta as string | null) ?? null,
    source: row.lane === 'a2a' ? 'a2a' : row.channel === 'voice' ? 'voice' : null,
    // `conversations.id`: resolved at ingest on inbound rows, stamped on the agent's own assistant/tool rows at
    // turn end, null for a background or engine turn. The dashboard uses it to hide background-run tool chips.
    conversationId: (row.conversation_id as string | null | undefined) ?? null,
    // Canonical attribution for the dashboard's origin classifier; mirrors the memory store and agents.ts.
    origin: deriveOrigin({
      role: row.role as Message['role'],
      content: (row.content as string | null) ?? null,
      ...legacyOriginInputs(row.lane as string | null, row.channel as string | null),
      sourceAgentId: (row.source_agent_id as string | null) ?? null,
      a2aThreadId: (row.a2a_thread_id as string | null) ?? null,
      a2aIntent: (row.a2a_intent as string | null) ?? null,
      a2aRequiresResponse: (row.a2a_requires_response as number | null) ?? null,
      inboundMeta: (row.inbound_meta as string | null) ?? null,
      originIntent: (row.origin_intent as string | null) ?? null,
    }),
    // The owner's taken-back mark, through the one reader; the message itself is never deleted.
    ...((row.role === 'user' && row.lane === 'owner' && standing(askIdForMessage(row.id as string)) === 'called_off')
      ? { calledOff: true } : {}),
  };
}

chatRouter.post('/:agentId/new-session', async (c) => {
  const agentId = c.req.param('agentId');
  try {
    const result = await resetSession(agentId, { callerAgentId: null });
    if (!result.ok) return c.json({ ok: false, error: result.error }, result.code === 'not_found' ? 404 : 400);
    logger.info('New session started', { agentId, agentName: result.name, archiveId: result.archiveId });
    return c.json({ ok: true, data: { archiveId: result.archiveId, sessionStartedAt: result.boundary } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Failed to start new session', { agentId, error: msg });
    return c.json({ ok: false, error: msg }, 500);
  }
});

export { chatRouter };
