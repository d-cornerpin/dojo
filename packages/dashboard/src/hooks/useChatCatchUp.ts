import { useEffect, useRef } from 'react';
import type { Message } from '@dojo/shared';
import * as api from '../lib/api';

/** One mapping from a stored message to what the chat draws (the load, the older pages and the
 *  reconnect catch-up all use it). */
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

interface CatchUp<T extends { id: string; createdAt: string; isStreaming?: boolean; pending?: boolean }> {
  /** The shared reconnect signal from `useWebSocket()`. */
  reconnectCount: number;
  agentId: string;
  /** Always the current agent (a ref), so an answer for an agent that was left is ignored. */
  agentIdRef: { current: string };
  /** False while a technique session has not decided what to show. */
  ready: boolean;
  /** Frames heard for this agent: a status frame newer than the question stands. */
  statusFrameSeqRef: { current: number };
  setMessages: (update: (prev: T[]) => T[]) => void;
  setIsWorking: (v: boolean) => void;
  setBackgroundStoppable: (v: boolean) => void;
  setLoadError: (v: string | null) => void;
  /** Loads the chat afresh, for a gap the newest page cannot close. */
  reload: () => void;
  toChat: (m: Message) => T;
}

/** Reconnect catch-up (never at mount): frames lost while the socket was down never arrive, so
 *  refetch status and merge the newest page in without disturbing scroll, pin or loading state.
 *  A page that does not reach back to what is shown would leave a hole: then the chat is loaded afresh. */
export function useChatCatchUp<T extends { id: string; createdAt: string; isStreaming?: boolean; pending?: boolean }>(o: CatchUp<T>): void {
  const seenRef = useRef(o.reconnectCount);
  const latestRef = useRef(0);
  useEffect(() => {
    if (seenRef.current === o.reconnectCount) return;
    seenRef.current = o.reconnectCount;
    if (!o.ready) return;
    const mine = ++latestRef.current;
    const forAgent = o.agentId;
    const stale = () => mine !== latestRef.current || forAgent !== o.agentIdRef.current;
    void (async () => {
      const seq = o.statusFrameSeqRef.current;
      let turnEnded = false; // the caught-up state says no live turn exists for this agent
      const agentResult = await api.getAgent(forAgent);
      if (stale()) return;
      if (agentResult.ok && o.statusFrameSeqRef.current === seq) {
        turnEnded = agentResult.data.status !== 'working';
        o.setIsWorking(!turnEnded);
        const f = agentResult.data.inFlight;
        o.setBackgroundStoppable(!!f && f.background > 0);
      }
      const result = await api.getChatHistory(forAgent, 200);
      if (stale() || !result.ok) return;
      o.setLoadError(null); // the chat is here after all
      const fetched = result.data.map(o.toChat);
      o.setMessages((prev) => {
        const held = prev.find((x) => !x.isStreaming && !x.pending);
        // Neither end reaches the other: rows are missing between them.
        if (held && fetched.length > 0 && !prev.some((x) => x.id === fetched[0].id) && !fetched.some((f) => f.id === held.id)) {
          o.reload();
          return prev;
        }
        const out = [...prev];
        let changed = false;
        for (const m of fetched) {
          const at = out.findIndex((x) => x.id === m.id);
          if (at < 0) { out.push(m); changed = true; }
          else if (out[at].isStreaming || out[at].pending) { out[at] = m; changed = true; } // the stored message arrived
        }
        // A streaming bubble whose turn ended, final not in the page, can never finish: it goes.
        const kept = turnEnded ? out.filter((x) => !x.isStreaming || fetched.some((f) => f.id === x.id)) : out;
        if (kept.length !== out.length) changed = true;
        return changed ? kept.sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : prev;
      });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.reconnectCount]);
}
