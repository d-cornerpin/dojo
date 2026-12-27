import { PanelHead } from '../components/PanelHead';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { WsEvent, InterAgentMessage } from '@dojo/shared';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { useActiveAgent } from '../components/ActiveAgentProvider';
import { withoutFence } from '../lib/channel-display';
import { parseMessageContent, type ContentBlock } from '../lib/message-content';
import { ToolChipRow, toolChips, toolResultsOf, type ToolChipData, type ToolResultInfo } from '../components/ToolBadge';
import { LoadFailed, Loading, When } from '../components/ui';

// What the viewed agent received from other agents and the engine, apart from the owner's chat.
// Live rows arrive as `interagent:message`.

// Drop a leading [A2A: …] / [SOURCE: …] envelope line: the sender and intent
// render as chips, so the raw marker is noise in the lane. Falls back to the
// full content when the strip would empty it.
function cleanContent(content: string): string {
  // A worker's report is shown as it was written, without the agent's fence lines.
  const stripped = withoutFence(content).replace(/^\[(?:A2A:|SOURCE:)[^\]]*\]\s*/i, '').trim();
  return stripped.length > 0 ? stripped : content.trim();
}

// A send that went nowhere reads so in its result: an error, or the transport's word for a drop.
const DROPPED = /^(Message not (sent|delivered)|Not delivered|Thread \S+ has reached the maximum|No other active agents)/m;

/** One call's words for another agent, or '': a send, the job given to a new helper, or a helper's final report. */
function sentWords({ id = '', name, input }: ContentBlock, results: Map<string, ToolResultInfo>): string {
  const arg = (input ?? {}) as Record<string, string | undefined>;
  const to = (who: string | undefined, words: string | undefined) =>
    !words ? '' : !who || /^[0-9a-f-]{8,}$/i.test(who) ? words : `To ${who}: ${words}`;
  const said = name === 'send_to_agent' ? to(arg.agent, arg.payload || arg.message)
    : name === 'broadcast_to_group' ? to('the group', arg.payload || arg.message)
    : name === 'spawn_agent' ? to(arg.name, arg.initial_message || arg.system_prompt)
    : name === 'complete_task' ? [arg.summary, arg.results].filter(Boolean).join('\n\n') : '';
  const result = results.get(id);
  if (!said || !result) return said;
  if (!(result.isError || DROPPED.test(result.content))) {
    // A broadcast that went out can still have missed somebody, and its result names who.
    const missed = name === 'broadcast_to_group' && result.content.match(/Not reached: .*/)?.[0];
    return missed ? `${said}\n${missed}` : said;
  }
  return `Not sent. ${said}\n(${result.content.replace(/^\[A2A:\w+\] /, '')})`;
}

/** What a row says to a person: its text, and the words it sent to other agents, which are stored as tool calls. */
function wordsOf(row: InterAgentMessage, results: Map<string, ToolResultInfo>): string {
  if (row.role === 'tool') return '';
  const { text, blocks } = parseMessageContent(row.content);
  if (!blocks) return cleanContent(text);
  return blocks.map((b) => b.type === 'text' ? cleanContent(b.text ?? '') : b.type === 'tool_use' ? sentWords(b, results) : '')
    .filter(Boolean).join('\n\n');
}

const LOADED_MESSAGES = 200;
const ENGINE_GROUP_KEY = '__engine__';

/** A stored row as a person reads it: what was said, and its calls as chat's short line. A result row says nothing. */
interface LaneMessage extends InterAgentMessage { body: string; chips: ToolChipData[] }

interface ThreadGroup {
  key: string;
  isEngine: boolean;
  label: string;
  messages: LaneMessage[];
  lastAt: string;
}

const IntentChip = ({ intent, engine }: { intent: string | null; engine: boolean }) => {
  if (!intent) return null;
  return <span className={`badge ${engine ? 'badge--warn' : ''}`}>{intent.replace(/[_-]+/g, ' ')}</span>;
};

/** `thread` is what the thread is called: a sender the heading already names is not named again. */
const MessageRow = ({ msg, thread, agentName }: { msg: LaneMessage; thread: string; agentName: string }) => {
  const engine = msg.originKind === 'engine';
  // A row that did not arrive is the viewed agent's own, and names no recipient.
  const own = !engine && msg.role !== 'user';
  const sender = own ? agentName : msg.senderName ?? msg.sourceAgentId ?? (engine ? 'The Dojo' : 'an agent');
  const recipient = own ? null : msg.recipientName ?? agentName;
  return (
    <div className="py-2 border-t border-hair first:border-t-0">
      <div className="flex flex-wrap items-center gap-1.5 mb-1">
        {sender !== thread && <span className="t-field text-ink">{sender}</span>}
        {recipient && <span className="text-ink-4 t-desc">to {recipient}</span>}
        <IntentChip intent={msg.intent} engine={engine} />
        {msg.requiresResponse && (
          <span className="badge">Reply needed</span>
        )}
        <span className="text-ink-4 t-desc ml-auto"><When at={msg.createdAt} /></span>
      </div>
      {msg.body && (
        <pre className="whitespace-pre-wrap t-talk break-words text-ink">
          {msg.body}
        </pre>
      )}
      <ToolChipRow chips={msg.chips} />
    </div>
  );
};

export function InterAgentLane() {
  const { agentId, agentName } = useActiveAgent();
  const [searchParams] = useSearchParams();
  const linkedThread = searchParams.get('thread');
  // Remembers the thread already scrolled to, so the deep-link scroll happens once, not on every re-render.
  const scrolledThreadRef = useRef<string | null>(null);
  const { subscribe, reconnectCount } = useWebSocket();
  const [messages, setMessages] = useState<InterAgentMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const agentIdRef = useRef(agentId);
  agentIdRef.current = agentId;

  // Load history. The ticket drops an answer that is no longer the latest ask (agent changed, retry).
  const loadTicket = useRef(0);
  const loadHistory = useCallback(async () => {
    const mine = ++loadTicket.current;
    const forAgent = agentId;
    setLoading(true); setLoadError(null);
    const result = await api.getInterAgentMessages(forAgent, LOADED_MESSAGES);
    if (mine !== loadTicket.current) return;
    if (result.ok) {
      // Merge: a live frame that arrived while this was in flight may not be in the answer yet.
      setMessages((prev) => {
        const known = new Set(result.data.map((m) => m.id));
        return [...result.data, ...prev.filter((m) => !known.has(m.id))];
      });
    } else setLoadError(result.error || 'unknown error');
    setLoading(false);
  }, [agentId]);

  // Reload whenever the viewed agent changes (the list starts empty for the new agent).
  useEffect(() => {
    setMessages([]); void loadHistory();
    return () => { loadTicket.current++; };
  }, [loadHistory]);

  // A reconnect re-asks for the newest messages and merges them in: the frames sent while the
  // socket was down are gone. What is on screen stays (no blanking); unknown ids are added.
  const seenReconnectRef = useRef(reconnectCount);
  const latestCatchUp = useRef(0);
  useEffect(() => {
    if (seenReconnectRef.current === reconnectCount) return;
    seenReconnectRef.current = reconnectCount;
    const mine = ++latestCatchUp.current;
    const forAgent = agentId;
    void (async () => {
      const result = await api.getInterAgentMessages(forAgent, LOADED_MESSAGES);
      if (mine !== latestCatchUp.current || forAgent !== agentIdRef.current || !result.ok) return;
      setMessages((prev) => {
        const known = new Set(prev.map((m) => m.id));
        const fresh = result.data.filter((m) => !known.has(m.id));
        return fresh.length === 0 ? prev : [...prev, ...fresh];
      });
    })();
  }, [reconnectCount, agentId]);

  // Live path: append inbound inter-agent messages for the viewed agent.
  useEffect(() => {
    const unsub = subscribe('interagent:message', (event: WsEvent) => {
      if (event.type !== 'interagent:message') return;
      if (event.agentId !== agentIdRef.current) return;
      const incoming = event.message;
      setMessages((prev) => {
        if (prev.some((m) => m.id === incoming.id)) return prev;
        return [...prev, incoming];
      });
    });
    return unsub;
  }, [subscribe]);

  // Group by thread; engine notices (no thread) collect into one bucket. Threads
  // are ordered by most-recent activity; messages within a thread stay
  // chronological.
  const groups = useMemo<ThreadGroup[]>(() => {
    const byKey = new Map<string, ThreadGroup>();
    const results = toolResultsOf(messages);
    for (const row of messages) {
      const m: LaneMessage = {
        ...row,
        body: wordsOf(row, results),
        chips: toolChips([row], results, false),
      };
      if (!m.body && !m.chips.length && !m.attachments?.length) continue;
      // Group by thread when the row carries one (engine-origin A2A requests do);
      // threadless rows (agent notices, threadless FYIs) collect in one bucket.
      const key = m.threadId ?? ENGINE_GROUP_KEY;
      let group = byKey.get(key);
      if (!group) {
        group = {
          key,
          isEngine: key === ENGINE_GROUP_KEY,
          label: '',
          messages: [],
          lastAt: m.createdAt,
        };
        byKey.set(key, group);
      }
      group.messages.push(m);
      if (m.createdAt > group.lastAt) group.lastAt = m.createdAt;
    }
    // Each thread is named by who wrote in it.
    for (const group of byKey.values()) {
      if (group.isEngine) {
        group.label = 'Notices';
        continue;
      }
      const senders = Array.from(
        new Set(group.messages.map((m) => m.senderName ?? m.sourceAgentId).filter((s): s is string => !!s)),
      );
      group.label = senders.join(', ') || 'Thread';
    }
    return Array.from(byKey.values()).sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
  }, [messages]);

  // Deep link from chat (?thread=…): lift that thread's card; if it is older than
  // the newest messages loaded, say so above the list.
  const linkedMissing = linkedThread !== null && !groups.some((g) => g.key === linkedThread);

  return (
    <>
      <PanelHead title="Agent threads" back={{ to: '/agents', label: 'Agents' }} />

      {loading ? <Loading /> : loadError !== null && groups.length === 0 ? (
        <LoadFailed what="these messages" error={loadError} onRetry={() => void loadHistory()} />
      ) : groups.length === 0 ? (
        <p className="empty">No messages yet. What other agents and the Dojo send {agentName || 'this agent'} shows up here.</p>
      ) : (
        <>
          {linkedMissing && (
            <p className="t-desc">That thread is older than the newest {LOADED_MESSAGES} messages shown here.</p>
          )}
          <div className="space-y-3">
          {groups.map((group, i) => (
            <div
              key={group.key}
              className={`card anim${linkedThread === group.key ? ' card--open' : ''}`}
              ref={linkedThread === group.key ? (el) => {
                if (el && scrolledThreadRef.current !== linkedThread) {
                  scrolledThreadRef.current = linkedThread;
                  el.scrollIntoView?.();
                }
              } : undefined}
              style={{ '--ci': `${40 + i * 30}ms` } as React.CSSProperties}
            >
              <div className="flex items-center gap-2 mb-1">
                <span className="t-title">{group.label}</span>
                <span className="text-ink-4 t-desc ml-auto">
                  {group.messages.length} message{group.messages.length === 1 ? '' : 's'}
                </span>
              </div>
              {group.messages.map((m) => (
                <MessageRow key={m.id} msg={m} thread={group.label} agentName={agentName} />
              ))}
            </div>
          ))}
          </div>
        </>
      )}
    </>
  );
}
