import { useEffect, useRef, type RefObject } from 'react';
import type { ChatMessageEvent } from '@dojo/shared';
import { markActivitySeen } from '../lib/api';
import { useWebSocket } from './useWebSocket';
import type { useWelcome } from './useWelcome';

/** This long without a sign of the owner, and he was away. */
export const AWAY_MS = 10 * 60_000;
const SIGNS = ['pointerdown', 'pointermove', 'touchmove', 'wheel', 'keydown'] as const;

/** Whether enough of a bubble stands uncovered in the chat's box: half of it, or half of the box. */
function inView(bubble: Element, box: Element): boolean {
  const b = bubble.getBoundingClientRect();
  const v = box.getBoundingClientRect();
  const top = Math.max(b.top, v.top, 0);
  const bottom = Math.min(b.bottom, v.bottom, window.innerHeight);
  if (bottom <= top || bottom - top < Math.min(b.height, v.height) / 2) return false;
  // Asking what lies on top there covers every page, dialog and canvas at once.
  return bubble.contains(document.elementFromPoint((b.left + b.right) / 2, (top + bottom) / 2));
}

/** Tells the server which messages were before the owner: the finished bubble in view, and a sign of him while it is.
 *  Live is what came while he was at its chat. Of the rest only the chat's newest is told, with no welcome up, and again
 *  after a change in Activity: the server takes it as an answer only once its turn has ended. */
export function useBeforeHim(chat: RefObject<HTMLElement>, agentId: string | null, welcome: Pick<ReturnType<typeof useWelcome>, 'up' | 'ask'>): void {
  const { up, ask } = welcome;
  const { subscribe, reconnectCount } = useWebSocket();
  const lastSign = useRef(Date.now());
  const live = useRef(new Set<string>());
  const told = useRef(new Set<string>());
  const newest = useRef<string>();
  useEffect(() => subscribe('chat:message', (e) => {
    const { agentId: from, message } = e as ChatMessageEvent;
    const box = chat.current;
    const there = document.visibilityState === 'visible' && Date.now() - lastSign.current < AWAY_MS;
    if (there && from === agentId && box && inView(box, box)) live.current.add(message.id);
  }), [subscribe, chat, agentId]);
  useEffect(() => subscribe('activity:changed', () => { newest.current = undefined; }), [subscribe]);
  // A report may have been lost with the connection.
  useEffect(() => { told.current.clear(); }, [reconnectCount]);
  useEffect(() => {
    const sign = (e: Event) => {
      // A pointer that did not move is the page moving under it.
      if (e.type === 'pointermove' && !(e as PointerEvent).movementX && !(e as PointerEvent).movementY) return;
      const box = chat.current;
      if (!box || document.visibilityState !== 'visible') return;
      const away = Date.now() - lastSign.current >= AWAY_MS;
      lastSign.current = Date.now();
      if (away) {
        live.current.clear();
        void ask();
        return;
      }
      const bubbles = [...box.querySelectorAll<HTMLElement>('[data-said]')];
      const seen = bubbles.filter(({ dataset: { said } }) => live.current.has(said!) && !told.current.has(said!)).filter((b) => inView(b, box)).map((b) => b.dataset.said!);
      if (seen.length) {
        seen.forEach((id) => told.current.add(id));
        void markActivitySeen({ onScreen: seen, live: true });
      }
      const last = bubbles.at(-1);
      const id = last?.dataset.said;
      if (!up.current && last && id && id !== newest.current && !live.current.has(id) && inView(last, box)) {
        newest.current = id;
        void markActivitySeen({ onScreen: [id], live: false });
      }
    };
    for (const type of SIGNS) window.addEventListener(type, sign, { capture: true, passive: true });
    return () => { for (const type of SIGNS) window.removeEventListener(type, sign, { capture: true }); };
  }, [chat, up, ask]);
}
