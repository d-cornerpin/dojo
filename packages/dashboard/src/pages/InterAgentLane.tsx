import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { WsEvent, InterAgentMessage } from '@dojo/shared';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { useActiveAgent } from '../components/ActiveAgentProvider';
import { formatDate } from '../lib/dates';
import { withoutFence } from '../lib/channel-display';

// Dedicated surface for agent-to-agent traffic and engine notices; rows ride the
// lane column on `messages`, and the human side reads the fail-closed
// chat_messages view (lane='owner'). Scope is the viewed agent as recipient:
// each agent's store holds the messages IT received. Live: `interagent:message`.

// Drop a leading [A2A: …] / [SOURCE: …] envelope line: the sender and intent
// render as chips, so the raw marker is noise in the lane. Falls back to the
// full content when the strip would empty it.
function cleanContent(content: string): string {
  // A worker's report is shown as it was written, without the agent's fence lines.
  const stripped = withoutFence(content).replace(/^\[(?:A2A:|SOURCE:)[^\]]*\]\s*/i, '').trim();
  return stripped.length > 0 ? stripped : content.trim();
}

const LOADED_MESSAGES = 200;
const ENGINE_GROUP_KEY = '__engine__';

interface ThreadGroup {
  key: string;
  isEngine: boolean;
  label: string;
  messages: InterAgentMessage[];
  lastAt: string;
}

// Intent chip. Peer A2A intents (QUESTION/ASSIGN/ANSWER/…) and engine intents
// (agent_notice/tracker/scheduler/…) both render as a compact pill, copying the
// badge style used on the chat bubbles.
const IntentChip = ({ intent, engine }: { intent: string | null; engine: boolean }) => {
  if (!intent) return null;
  const label = intent.replace(/[_-]+/g, ' ').toUpperCase();
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono ${
        engine ? 'bg-cp-teal/10 text-cp-teal' : 'bg-ui/[0.06] text-tertiary'
      }`}
    >
      {label}
    </span>
  );
};

const MessageRow = ({ msg, recipientFallback }: { msg: InterAgentMessage; recipientFallback: string }) => {
  const engine = msg.originKind === 'engine';
  const sender = msg.senderName ?? msg.sourceAgentId ?? (engine ? 'Engine' : 'an agent');
  const recipient = msg.recipientName ?? recipientFallback;
  const body = cleanContent(msg.content);
  return (
    <div className="py-2 border-t border-ui/[0.06] first:border-t-0">
      <div className="flex flex-wrap items-center gap-1.5 mb-1">
        <span className="text-xs font-medium text-ui/90">{sender}</span>
        <span className="text-tertiary text-[11px]">to {recipient}</span>
        <IntentChip intent={msg.intent} engine={engine} />
        {msg.requiresResponse && (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono bg-ui/[0.06] text-tertiary">
            REPLY NEEDED
          </span>
        )}
        <span className="text-tertiary text-[10px] ml-auto">{formatDate(msg.createdAt)}</span>
      </div>
      {body && (
        <pre className="whitespace-pre-wrap font-sans text-xs sm:text-sm leading-relaxed break-words text-ui/80">
          {body}
        </pre>
      )}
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
    for (const m of messages) {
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
    // Label each thread from its participants (senders seen on it) + short id.
    for (const group of byKey.values()) {
      if (group.isEngine) {
        group.label = 'Notices';
        continue;
      }
      const senders = Array.from(
        new Set(group.messages.map((m) => m.senderName ?? m.sourceAgentId).filter((s): s is string => !!s)),
      );
      const short = group.key.slice(0, 8);
      group.label = senders.length > 0 ? `${senders.join(', ')} · ${short}` : `Thread ${short}`;
    }
    return Array.from(byKey.values()).sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
  }, [messages]);

  // Deep link from chat (?thread=…): ring that thread's tile; if it is older than
  // the newest messages loaded, say so above the list.
  const linkedMissing = linkedThread !== null && !groups.some((g) => g.key === linkedThread);

  return (
    <>
      <header className="phead">
        <h2 className="phead__title">Agent Threads</h2>
        <span className="phead__meta">Inter-agent</span>
      </header>

      {loading ? (
        <p className="text-tertiary" style={{ fontSize: 12 }}>Loading…</p>
      ) : loadError !== null && groups.length === 0 ? (
        <div className="text-tertiary" style={{ fontSize: 12 }}>
          <p>Could not load inter-agent messages: {loadError}</p><button type="button" className="btn btn-secondary mt-2" onClick={() => void loadHistory()}>Retry</button></div>
      ) : groups.length === 0 ? (
        <p className="text-tertiary" style={{ fontSize: 12 }}>
          No inter-agent messages yet. Agent-to-agent coordination and engine notices for {agentName || 'this agent'} show up here.
        </p>
      ) : (
        <>
          {linkedMissing && (
            <p className="text-tertiary" style={{ fontSize: 12 }}>That thread is older than the newest {LOADED_MESSAGES} messages shown here.</p>
          )}
          <div className="space-y-3">
          {groups.map((group, i) => (
            <div
              key={group.key}
              className={`tile anim${linkedThread === group.key ? ' ring-1 ring-cp-teal/40' : ''}`}
              ref={linkedThread === group.key ? (el) => {
                if (el && scrolledThreadRef.current !== linkedThread) {
                  scrolledThreadRef.current = linkedThread;
                  el.scrollIntoView?.();
                }
              } : undefined}
              style={{ '--ci': `${40 + i * 30}ms` } as React.CSSProperties}
            >
              <div className="flex items-center gap-2 mb-1">
                <span className="text-sm font-medium text-ui/90">{group.label}</span>
                <span className="text-tertiary text-[10px] ml-auto">
                  {group.messages.length} message{group.messages.length === 1 ? '' : 's'}
                </span>
              </div>
              {group.messages.map((m) => (
                <MessageRow key={m.id} msg={m} recipientFallback={agentName} />
              ))}
            </div>
          ))}
          </div>
        </>
      )}
    </>
  );
}
