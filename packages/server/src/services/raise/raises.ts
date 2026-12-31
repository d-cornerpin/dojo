// THE RECORD of what the agent brought the owner unasked. `checkRaise` writes the tell and questions the door it
// was aimed at; the one thing it refuses is a raise the owner's own never covers, never a send to him, and the
// engine itself never writes a word to the owner.
import { v4 as uuidv4 } from 'uuid';
import { stripMoodMarker } from '@dojo/shared';
import { afterCommit, withUnit } from '../../db/unit.js';
import { heldLine, linkOwnerQuestion } from '../../work/owner-task.js';
import { getDb } from '../../db/connection.js';
import { getOwnerName } from '../../config/platform.js';
import { setConfigValue } from '../../config/config-value.js';
import { checkRequired } from '../../agent/tool-helpers.js';
import { turnContext } from '../../agent/turn-context.js';
import { currentAddress } from '../../agent/v2/turn-address.js';
import { conversationFor, recordDelivery } from '../../agent/v2/deliveries.js';
import { insertMessage } from '../../memory/message-store.js';
import { RAISE_TO_OWNER_INTENT } from '../../memory/origin-intents.js';
import { broadcast } from '../../gateway/ws.js';
import { generateEmbedding, queueEmbedding } from '../../memory/embeddings.js';
import { vectorSearch } from '../../memory/vector-search.js';
import { renderInstant } from '../../memory/message-stamp.js';
import { ROW_COLS, normalizeQuote, ownerSaidSince, ownerWroteAfter, ownerWords } from '../../tracker/owner-words.js';
import { recordVaultUse } from '../../vault/store.js';
import { onALook, readLookState } from '../look/state.js';
import { getPresence } from '../presence.js';
import { initiativeOn, LEDGER_CHANNEL, ownerDoors, replyGoesElsewhere, sendReachedOwner, unpromptedSendsToOwner, type Door } from '../owner-now.js';
import { sharingFor } from '../channel-safe-senders.js';
import { isOwnerOn } from '../owner-on.js';
import { activityChanged } from '../activity.js';

/** A ref that already names its kind stands; a bare id becomes the row it names on one read; anything else stays as written. */
function refOf(word: string): string {
  if (/^(msg|vault|work|cal):/.test(word)) return word;
  const db = getDb(), has = (table: string) => db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(word);
  return has('messages') ? `msg:${word}` : has('vault_entries') ? `vault:${word}` : has('work') ? `work:${word}` : word;
}

/** An `about` entry naming a label of the look's page (a `c`, `m` or `r` with digits, bracketed or not) gives the ref saved
 *  for it, on a look turn only, so a label carried into a later turn stays as written rather than reading a newer
 *  page's saves. */
function refResolver(agentId: string, about: string[]): (word: string) => string {
  const label = /^\[?([cmr]\d+)\]?$/;
  if (!about.some((w) => label.test(w)) || !onALook(agentId)) return refOf;
  const labels = readLookState().inFlight?.labels ?? {};
  return (word) => { const m = label.exec(word); return m ? labels[m[1]] ?? word : refOf(word); };
}

/** True the first time one kind of question comes up in a turn and false after it, so the next call of that kind
 *  goes through whatever its wording; no turn means no question. Every such question shares the turn's one set. */
function askOnce(agentId: string, key: string): boolean {
  const bag = turnContext(agentId);
  if (!bag || bag.refusedOnceSigs.has(key)) return false;
  bag.refusedOnceSigs.add(key);
  return true;
}

/** The owner's first message after a tell, worded as no more than that: it need not be his answer to it. */
const nextWords = (words: string): string => `The owner's next message, which may be about this or about something else: "${words}".`;

/** Two raise topics this alike are the same thing. */
export const SAME_TOPIC = 0.85;

/** The ONE answer to "did this recorded tell reach the owner": how many delivered rows of its turn on the door's
 *  ledger channel reached him, or, on the dashboard, 1 for the turn's own answer row of the assistant standing in
 *  a dashboard conversation. 0 is no. Nothing stores it; a turn it cannot name, or a failed read, answers 0. */
function sendsOf(agentId: string, row: { channel: string; turnNumber: number | null }): number {
  if (row.turnNumber === null) return 0;
  try {
    const db = getDb();
    const ledger = LEDGER_CHANNEL[row.channel as Door['door']];
    // Few rows per turn: on a contact's turn the contact's own delivered reply shares the turn with a tell.
    const toHim = sendReachedOwner();
    const reached = (db.prepare(
      `SELECT recipient_id AS recipientId FROM deliveries WHERE agent_id = ? AND turn_number = ? AND outcome = 'delivered' AND channel = ? LIMIT 50`,
    ).all(agentId, row.turnNumber, ledger) as Array<{ recipientId: string | null }>).filter((r) => toHim(ledger, r.recipientId)).length;
    // Off the dashboard only that ledger row counts: what left the turn by another door is not this tell's doing.
    if (reached > 0 || row.channel !== 'dashboard') return reached;
    return db.prepare(
      `SELECT 1 FROM turns t JOIN messages m ON m.id = t.answer_message_id AND m.role = 'assistant'
         LEFT JOIN conversations c ON c.id = m.conversation_id
        WHERE t.agent_id = ? AND t.turn_number = ? AND (m.conversation_id IS NULL OR c.channel = 'dashboard') LIMIT 1`,
    ).get(agentId, row.turnNumber) ? 1 : 0;
  } catch { return 0; }
}

/** Off the dashboard one message carries one thing or several, and no record says which: when the turn recorded
 *  more on this door than it sent, the line that says so; else ''. The dashboard's one reply carries them all. */
function fewerSent(agentId: string, row: { channel: string; turnNumber: number | null }, sends: number): string {
  if (sends === 0 || row.channel === 'dashboard') return '';
  const { n } = getDb().prepare(
    `SELECT COUNT(*) AS n FROM raises WHERE agent_id = ? AND turn_number = ? AND channel = ? AND state = 'told'`,
  ).get(agentId, row.turnNumber, row.channel) as { n: number };
  return n > sends ? ` ${n} things recorded, ${sends} message${sends === 1 ? '' : 's'} sent: check this one was in it.` : '';
}

/** Did the agent's turn end by telling the owner on the dashboard: a `told` row of that turn on that door. */
export function toldOnDashboard(agentId: string, turnNumber: number): boolean {
  return !!getDb().prepare(
    `SELECT 1 FROM raises WHERE agent_id = ? AND turn_number = ? AND state = 'told' AND channel = 'dashboard' LIMIT 1`,
  ).get(agentId, turnNumber);
}

interface EarlierTell { id: string; topic: string; channel: string; refs: string | null; turn_number: number | null; atMs: number }
const TELL_COLS = 'id, topic, channel, refs, turn_number, unixepoch(created_at) * 1000 AS atMs';
/** The refs a raise row stored, as the strings they were written as. */
const storedRefs = (stored: string | null): string[] => {
  try {
    const list = JSON.parse(stored ?? '[]');
    return Array.isArray(list) ? list.filter((r): r is string => typeof r === 'string') : [];
  } catch { return []; }
};
const sharesARef = (stored: string | null, refs: string[]): boolean => storedRefs(stored).some((r) => refs.includes(r));

/** The newest told row of the last 30 days that shares a ref with these. Bounded: two hundred rows, refs parsed in code. */
function refTell(agentId: string, refs: string[]): EarlierTell | null {
  const floor = Date.now() - 30 * 24 * 60 * 60 * 1000;
  return (getDb().prepare(
    `SELECT ${TELL_COLS} FROM raises
      WHERE agent_id = ? AND state = 'told' AND unixepoch(created_at) * 1000 >= ? ORDER BY created_at DESC LIMIT 200`,
  ).all(agentId, floor) as EarlierTell[]).find((r) => sharesARef(r.refs, refs)) ?? null;
}

/** The newest tell of the last 30 days that is the same thing as this call: it shares a ref with it, or its topic
 *  reads alike. Both reads are bounded, two hundred rows and three vectors, and a failed one says only nothing found. */
async function earlierTell(agentId: string, topic: string, refs: string[], vector: Float32Array | null): Promise<EarlierTell | null> {
  const db = getDb();
  const floor = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const byRef = refTell(agentId, refs);
  let byTopic: EarlierTell | null = null;
  if (vector) {
    try {
      const hits = await vectorSearch(topic, agentId, { sourceType: 'raise', limit: 3, minSimilarity: SAME_TOPIC, queryEmbedding: vector });
      for (const hit of hits) {
        const row = db.prepare(
          `SELECT ${TELL_COLS} FROM raises
            WHERE id = ? AND agent_id = ? AND state = 'told' AND unixepoch(created_at) * 1000 >= ?`,
        ).get(hit.sourceId, agentId, floor) as EarlierTell | undefined;
        if (row && (!byTopic || row.atMs > byTopic.atMs)) byTopic = row;
      }
    } catch { return byRef; }
  }
  if (!byTopic) return byRef;
  return byRef && byRef.atMs > byTopic.atMs ? byRef : byTopic;
}

/** The agent's words for the owner become his dashboard row, its ledger row, and then the live card, in that order:
 *  the card runs the dashboard seam, which writes a delivery of its own, and closes the request of the person this
 *  turn answers unless a `dashboard` row already names this post. The same words in one turn are one post. */
export function postOnDashboard(agentId: string, words: string, needsReply = false): string {
  return withUnit(() => {
    const turnNumber = turnContext(agentId)?.turnNumber ?? null;
    const posted = getDb().prepare('SELECT id FROM messages WHERE agent_id = ? AND turn_number = ? AND origin_intent = ? AND content = ?')
      .get(agentId, turnNumber, RAISE_TO_OWNER_INTENT, words) as { id: string } | undefined;
    if (posted) {
      if (needsReply) linkOwnerQuestion(agentId, words, posted.id);
      return posted.id;
    }
    const conversationId = conversationFor({ agentId, tool: 'raise', channel: 'dashboard', outcome: 'delivered' });
    const id = insertMessage({ agentId, role: 'assistant', content: words, conversationId, turnNumber, originIntent: RAISE_TO_OWNER_INTENT }).id;
    const receipt = recordDelivery({ agentId, tool: 'raise', channel: 'dashboard', outcome: 'delivered', messageId: id, conversationId });
    if (receipt.kind !== 'applied') throw new Error('Could not record the dashboard post.');
    if (needsReply) linkOwnerQuestion(agentId, words, id);
    afterCommit(() => {
      broadcast({
        type: 'chat:message', agentId,
        message: { id, agentId, role: 'assistant' as const, content: words, conversationId, tokenCount: null, modelId: null, cost: null, latencyMs: null, createdAt: new Date().toISOString() },
      });
      activityChanged();
    });
    return id;
  });
}

const HOW_TO_ASK = 'If you need an answer, call work_open(kind="task", assigned_to="user", title="<the question>").';

export async function checkRaise(agentId: string, args: Record<string, unknown>): Promise<{ content: string; isError: boolean }> {
  if (args.decision !== 'tell' && args.decision !== 'never') return { content: 'Error: decision must be "tell" or "never".', isError: true };
  const bad = checkRequired([
    { name: 'topic', value: args.topic, type: 'string' },
    { name: 'decision', value: args.decision, type: 'string' },
    { name: 'why', value: args.why, type: 'string' },
  ]);
  if (bad) return { content: bad, isError: true };
  const about = (Array.isArray(args.about) ? args.about : []).filter((a): a is string => typeof a === 'string').slice(0, 20);
  const refs = about.map(refResolver(agentId, about));

  // The owner's own words are the only key that takes a kind of thing off the table, and a never sends nothing, so it
  // needs no channel and no door. His sentence has to postdate the last time this same thing was told, if it ever was.
  if (args.decision === 'never') {
    const since = refTell(agentId, refs)?.atMs ?? Date.now() - 14 * 24 * 60 * 60 * 1000;
    const sentence = normalizeQuote(args.why as string);
    if (!ownerSaidSince(since, sentence, agentId)) {
      return { content: `These are not words ${getOwnerName()} wrote to you. Quote a whole sentence of ${getOwnerName()}'s message in why.`, isError: true };
    }
    // His words being his says nothing about what they are about: the two are put side by side once before it counts.
    if (askOnce(agentId, `raise|never|${sentence}`)) {
      return {
        content: `Nothing recorded yet. This would keep "${args.topic as string}" from ${getOwnerName()} from now on, on this sentence`
          + ` of theirs: "${args.why as string}". If the sentence is about this very thing, repeat the same call;`
          + ' if it is about something else, name that as the topic.',
        isError: false,
      };
    }
    const id = uuidv4();
    getDb().prepare(`INSERT INTO raises (id, agent_id, topic, refs, state, channel, why, turn_number) VALUES (?, ?, ?, ?, 'never', NULL, ?, ?)`)
      .run(id, agentId, args.topic as string, JSON.stringify(refs), args.why as string, turnContext(agentId)?.turnNumber ?? null);
    queueEmbedding('raise', id, agentId, args.topic as string);
    return { content: `Recorded: you will not raise this again until ${getOwnerName()} says otherwise.`, isError: false };
  }

  // The one vector of this call: the never read below is the first to ask for it, and nothing re-embeds the topic.
  let vector: Float32Array | null = null;
  try { vector = await generateEmbedding(args.topic as string, { agentId, timeoutMs: 1500 }); } catch { vector = null; }

  // The owner's own hold stands until a whole sentence he wrote after it lifts it, every hold that covers this. The two
  // are put side by side once before the sentence counts, and the hold goes only with the tell that is recorded.
  const lifted = new Set<string>();
  for (let never = await neverCovering(agentId, refs, vector, lifted); never; never = await neverCovering(agentId, refs, vector, lifted)) {
    const sentence = normalizeQuote(args.why as string);
    if (sentence === normalizeQuote(never.why) || !ownerSaidSince(never.atMs, sentence, agentId)) {
      return {
        content: `${getOwnerName()} said not to raise this: "${never.why}" (${renderInstant(never.atMs)}).`
          + ` It stays off until ${getOwnerName()} says otherwise. If ${getOwnerName()} has since said otherwise,`
          + ' quote that whole sentence in why.',
        isError: true,
      };
    }
    if (askOnce(agentId, `raise|lift|${never.id}|${sentence}`)) {
      return {
        content: `Nothing recorded yet. ${getOwnerName()} said not to raise this: "${never.why}". This sentence of theirs would`
          + ` lift that: "${args.why as string}". If it takes the earlier one back, repeat the same call; if it is about`
          + ' something else, leave this unraised.',
        isError: false,
      };
    }
    lifted.add(never.id);
  }

  const doors = ownerDoors();
  const door = doors.find((d) => d.door === args.channel);
  if (!door) {
    const wanted = typeof args.channel === 'string' && args.channel ? args.channel : '(no channel)';
    return { content: `Recorded nothing: ${wanted} is not set up on this box; these are: ${doors.map((d) => d.door).join(', ')}.`, isError: false };
  }

  const address = currentAddress(agentId);
  const elsewhere = replyGoesElsewhere(agentId);
  // The words for the owner are the agent's `message` when it is non-empty text, else none.
  const words = typeof args.message === 'string' && args.message.trim() !== '' ? args.message : null;
  if (door.door === 'dashboard' && elsewhere && words === null) {
    return { content: `Error: your reply on this turn goes to ${address?.name}, not to the dashboard. Put the words for ${getOwnerName()} in message.`, isError: true };
  }
  const separate = door.door === 'dashboard' && elsewhere && words !== null;
  const missing = separate && typeof args.needs_reply !== 'boolean';
  if (missing && [args.topic as string, words].every((w) => askOnce(agentId, `raise|needs_reply|${normalizeQuote(w)}`))) {
    return { content: 'Error: nothing posted. Repeat with needs_reply set to true if you need an answer, false for information.', isError: true };
  }
  // The repeat question, once per earlier tell in a turn: what was already raised, whether it ever reached him, and
  // what he wrote since. The call that asks it records nothing; the next one goes through whatever its wording.
  const earlier = await earlierTell(agentId, args.topic as string, refs, vector);
  if (earlier && askOnce(agentId, `raise|repeat|${earlier.id}`)) {
    const was = { channel: earlier.channel, turnNumber: earlier.turn_number };
    const sends = sendsOf(agentId, was);
    const notSent = sends > 0 ? fewerSent(agentId, was, sends) : ' It was recorded but not sent.';
    const wrote = ownerWroteAfter(agentId, earlier.atMs, { limit: 1 })[0];
    const his = wrote ? nextWords(wrote.words.slice(0, 80)) : `No word from ${getOwnerName()} since.`;
    return {
      content: `You already raised this on ${renderInstant(earlier.atMs)} by ${earlier.channel}: "${earlier.topic}".`
        + `${notSent} ${his} Raise it again only if something is new; repeat the same call to record it anyway.`,
      isError: false,
    };
  }

  // The Out question: not on his own turn (he is the one writing it), not with his switch off, and once a turn.
  const outAndNotHisTurn = door.door === 'dashboard' && initiativeOn() && getPresence() === 'away'
    && !(address?.kind === 'person' && address.isOwner);
  const otherDoors = doors.filter((d) => d.door !== 'dashboard');
  let doorsChanged = false;
  if (outAndNotHisTurn) {
    // The door list is saved on every dashboard tell while he is Out and the turn is not his own, asked about or not:
    // the one sentence naming a door that would have reached him is said on the tell where the list changed, not after.
    const list = doors.map((d) => d.door).sort().join(',');
    const saved = getDb().prepare(`SELECT value FROM config WHERE key = 'no_door_said'`).get() as { value: string } | undefined;
    doorsChanged = saved?.value !== list;
    setConfigValue('no_door_said', list);
    if (otherDoors.length > 0 && askOnce(agentId, 'raise|out')) {
      return {
        content: `${getOwnerName()} is Out: not looking at the dashboard. If it can wait, record a commitment with a time;`
          + ` if they should know now, choose one of: ${otherDoors.map((d) => d.door).join(', ')}.`
          + ' Repeat the same call to post it on the dashboard anyway.',
        isError: false,
      };
    }
  }

  const id = uuidv4();
  withUnit(() => {
    for (const held of lifted) getDb().prepare('DELETE FROM raises WHERE id = ?').run(held);
    // created_at is UTC text at one-second resolution, so every later read of a raise's time is unixepoch(created_at) * 1000: a bare column compared with a millisecond number passes every row.
    getDb().prepare(`INSERT INTO raises (id, agent_id, topic, refs, state, channel, why, turn_number) VALUES (?, ?, ?, ?, 'told', ?, ?, ?)`)
      .run(id, agentId, args.topic as string, JSON.stringify(refs), door.door, args.why as string, turnContext(agentId)?.turnNumber ?? null);
    if (separate) postOnDashboard(agentId, words, args.needs_reply === true);
    afterCommit(() => queueEmbedding('raise', id, agentId, args.topic as string));
  });
  for (const ref of refs) if (ref.startsWith('vault:')) recordVaultUse([ref.slice('vault:'.length)]);
  if (door.door === 'dashboard') {
    const parts = [elsewhere ? `Posted on ${getOwnerName()}'s dashboard.` : `Recorded. Write it to ${getOwnerName()} as your reply on this turn.`];
    if (!separate) parts.push(HOW_TO_ASK);
    else if (missing) parts.push(`Posted as information. No question was opened. ${HOW_TO_ASK}`);
    const alone = outAndNotHisTurn && otherDoors.length === 0;
    if (alone) {
      parts.push(`Nothing else reaches ${getOwnerName()} on this box.`);
      if (doorsChanged) {
        parts.push('If this could not wait, say so once in your message and name the channel that would have reached them'
          + ' (iMessage, texts or calls through the phone service, mail, or Teams, in Settings > Channels).');
      }
    }
    if (separate && args.needs_reply === true) parts.push(`The question is in Activity.${heldLine(agentId)}`);
    return { content: parts.join(' '), isError: false };
  }
  return { content: `Recorded; nothing has been sent yet. Send it now with ${door.how}. ${HOW_TO_ASK}`, isError: false };
}

/** The senders behind a ref list, minus the ones that can never cover a thing: an empty sender, the owner himself
 *  (whose silence is not a refusal), and people standing on an approved list, whose sharing of one thing must not
 *  silence everything they send. */
function countedSenders(refs: string[]): Set<string> {
  const db = getDb();
  const out = new Set<string>();
  for (const ref of refs) {
    if (!ref.startsWith('msg:')) continue;
    const row = db.prepare(`SELECT ${ROW_COLS} FROM messages WHERE id = ?`)
      .get(ref.slice('msg:'.length)) as Parameters<typeof ownerWords>[0] | undefined;
    const sender = row?.sender_id ?? '';
    // The owner is judged by what the row IS, not by the address column: his own words are never a refusal.
    if (!row || !sender || ownerWords(row, 0) !== null || isOwnerOn(row.channel, sender)) continue;
    if (sharingFor(row.channel, sender) !== null) continue;
    out.add(sender);
  }
  return out;
}

/** The ONE answer to "did the owner say not to raise this": the newest never row of this agent that either shares a
 *  counted sender with these refs or whose topic reads at least SAME_TOPIC like the given one. Bounded: a hundred
 *  rows and a hundred vectors; a failed vector read says only nothing found. */
export async function neverCovering(agentId: string, refs: string[], topicVector: Float32Array | null, lifted: ReadonlySet<string> = new Set()): Promise<{ id: string; why: string; atMs: number } | null> {
  const rows = getDb().prepare(
    `SELECT id, refs, why, unixepoch(created_at) * 1000 AS atMs FROM raises
      WHERE agent_id = ? AND state = 'never' ORDER BY created_at DESC LIMIT 100`,
  ).all(agentId) as Array<{ id: string; refs: string | null; why: string | null; atMs: number }>;
  let alike: Set<string> | null = null;
  if (topicVector && rows.length > 0) {
    try {
      const hits = await vectorSearch('', agentId, { sourceType: 'raise', limit: 100, minSimilarity: SAME_TOPIC, queryEmbedding: topicVector });
      alike = new Set(hits.map((h) => h.sourceId));
    } catch { alike = null; }
  }
  const mine = countedSenders(refs);
  for (const row of rows) {
    if (lifted.has(row.id)) continue;
    const covers = alike?.has(row.id) === true
      || (mine.size > 0 && [...countedSenders(storedRefs(row.refs))].some((s) => mine.has(s)));
    if (covers) return { id: row.id, why: row.why ?? '', atMs: row.atMs };
  }
  return null;
}

/** One entry of the record of what the agent brought the owner: a told row, or a delivered send no told row names. */
export interface Raised {
  atMs: number;
  channel: string;
  topic: string | null;
  why: string | null;
  sent: boolean;
  /** `fewerSent`'s line, '' when nothing is in doubt. */
  doubt: string;
  tool: string | null;
  reply: string | null;
}

/** The opening of what one send said, on one line; '' when its row holds no words. A dashboard send is its answer row. */
function sentOpening(deliveryId: string): string {
  const row = getDb().prepare(
    `SELECT CASE WHEN d.tool = 'dashboard' THEN m.content WHEN json_valid(d.payload_json) THEN json_extract(d.payload_json, '$.text') END AS words
       FROM deliveries d LEFT JOIN messages m ON m.id = d.message_id WHERE d.id = ?`,
  ).get(deliveryId) as { words: string | null } | undefined;
  return stripMoodMarker(row?.words ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** The ONE reader of what the agent brought the owner: his told rows since `sinceMs` newest first, plus every
 *  delivered send of `unpromptedSendsToOwner` no told row of the same turn number and door accounts for, cut to
 *  `limit`; `sent` and `doubt` come from `sendsOf`, and `reply` the first eighty characters of his first message after each.
 *  Nothing here stores anything. */
export function raised(agentId: string, sinceMs: number, limit: number): Raised[] {
  const rows = getDb().prepare(
    `SELECT topic, channel, why, turn_number AS turnNumber, unixepoch(created_at) * 1000 AS atMs
       FROM raises
      WHERE agent_id = ? AND state = 'told' AND unixepoch(created_at) * 1000 >= ?
      ORDER BY created_at DESC LIMIT ?`,
  ).all(agentId, sinceMs, limit) as Array<{ topic: string; channel: string; why: string | null; turnNumber: number | null; atMs: number }>;
  // A send of a turn whose tell named this same door is that tell's own send, not a second thing brought to him.
  const told = new Set(rows.map((r) => `${r.turnNumber}|${LEDGER_CHANNEL[r.channel as Door['door']]}`));
  const sends = unpromptedSendsToOwner(sinceMs)
    .filter((s) => s.outcome === 'delivered' && !told.has(`${s.turnNumber}|${s.channel}`))
    .map((s): Raised => ({ atMs: s.atMs, channel: s.channel, topic: sentOpening(s.id) || null, why: null, sent: true, doubt: '', tool: s.tool, reply: null }));
  const entries = rows
    .map((r): Raised => {
      const n = sendsOf(agentId, r);
      return { atMs: r.atMs, channel: r.channel, topic: r.topic, why: r.why, sent: n > 0, doubt: fewerSent(agentId, r, n), tool: null, reply: null };
    })
    .concat(sends)
    .sort((a, b) => b.atMs - a.atMs)
    .slice(0, limit);
  return entries.map((e) => ({ ...e, reply: ownerWroteAfter(agentId, e.atMs, { limit: 1 })[0]?.words.slice(0, 80) ?? null }));
}

/** The ONE renderer of that record: the tell's own words and why, whether it reached him, and his first words since. */
export function raisedLines(agentId: string, sinceMs: number, limit: number): string[] {
  return raised(agentId, sinceMs, limit).map((r) => {
    const head = r.tool === null
      ? `${renderInstant(r.atMs)} by ${r.channel}: ${r.topic}. Why: ${r.why}.`
      : `${renderInstant(r.atMs)} by ${r.channel}: sent with ${r.tool}${r.topic === null ? '' : `: "${r.topic}"`}, no raise recorded.`;
    const sent = r.sent ? r.doubt : ' Recorded, not sent.';
    const his = r.reply === null ? ' No word from the owner since.' : ` ${nextWords(r.reply)}`;
    return `${head}${sent}${his}`;
  });
}
