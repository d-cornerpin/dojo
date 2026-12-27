import { useCallback, useEffect, useRef, useState } from 'react';
import { request, requestRaw } from '../lib/api';
export type BrowserStatus = {
  enabled: boolean;
  agent: string;
  open: boolean;
  active: boolean;
  site: string;
  current?: string;
  visible?: boolean;
  request?: { id: string; reason: string; };
  tabs?: { id: string; site: string; title?: string; opener?: string; }[];
  paused: boolean;
  accounts: { id: string; label: string; }[];
  selected: string | null;
  signInProblem?: string;
};
type Link = { id: string; take: boolean; };
type Display = { site?: string | null; src: string; epoch: number; seq: number; };
export type Message = Record<string, unknown>;
export type Controls = {
  dialog?: { token: string; type: string; message: string; };
  field?: { id: string; type: string; choices?: string[]; };
};
export const phoneWidth = () => (window.matchMedia?.('(max-width:768px),(max-width:950px) and (max-height:535px)').matches ? Math.min(760, Math.max(320, window.innerWidth)) : undefined);
const endpoint = '/browser/control';
export async function send<T>(msg: Message) {
  const res = await request<T>(endpoint, { method: 'POST', body: JSON.stringify(msg) });
  if (!res.ok) throw new Error(res.error);
  return res.data;
}
const reason = (err: unknown) => (err instanceof Error ? err.message : 'Connection lost.');
// The card, globe and open panel share a single poll and one in-flight status read.
const listeners = new Map<(value: BrowserStatus) => void, number>();
let timer: ReturnType<typeof setTimeout>, loading: Promise<boolean> | undefined;
function refresh() {
  return loading ??= request<BrowserStatus>('/browser/status').then(r => {
    if (r.ok) for (const update of listeners.keys()) update(r.data);
    return r.ok && !r.data.enabled;
  }).catch(() => false).finally(() => { loading = undefined; });
}
function tick() {
  clearTimeout(timer);
  if (!listeners.size) return;
  if (!document.hidden) void refresh();
  timer = setTimeout(tick, Math.min(...listeners.values()));
}
export function useBrowserStatus(ms: number) {
  const [state, setState] = useState<BrowserStatus>();
  useEffect(() => {
    listeners.set(setState, ms);
    window.addEventListener('dojo-browser', tick); tick();
    return () => { listeners.delete(setState); if (!listeners.size) { window.removeEventListener('dojo-browser', tick); clearTimeout(timer); loading = undefined; } };
  }, [ms]);
  return { state, refresh };
}
export function useViewer(refresh: () => Promise<boolean>) {
  const [link, setLink] = useState<Link>();
  const [display, setDisplay] = useState<Display>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const peer = useRef<Link>();
  const [controls, setControls] = useState<Controls>({});
  const [continued, setContinued] = useState(false);
  const recover = useRef<string>();
  const lastText = useRef<{ event: Message; sent: boolean; }>();
  const [retry, setRetry] = useState(0);
  const returning = useRef(false);
  const generation = useRef(0);
  const pending = useRef(Promise.resolve());
  const shown = useRef('');
  const clear = useCallback(() => {
    ++generation.current;
    peer.current = undefined;
    setLink(undefined);
    setControls({});
    lastText.current = undefined;
    if (shown.current) URL.revokeObjectURL(shown.current);
    shown.current = '';
    setDisplay(undefined);
  }, []);
  const attempt = useCallback(
    async (op: () => Promise<void>) => {
      setBusy(true);
      setError('');
      try {
        await op();
      } catch (err) {
        setError(reason(err));
      } finally {
        setBusy(false);
        void refresh();
      }
    },
    [refresh],
  );
  const leave = useCallback(
    async (resume = false) => {
      const old = peer.current;
      if (resume && !old) throw new Error('Reconnect before returning control.');
      if (resume && old) {
        returning.current = true;
        try {
          await pending.current;
          if (peer.current !== old) throw new Error('Connection changed. Reconnect before returning control.');
          clear();
          const result = await send<{ continued?: boolean; }>({ op: 'leave', id: old.id, resume: true });
          setContinued(!!result?.continued);
          window.dispatchEvent(new Event('dojo-browser'));
        } finally {
          returning.current = false;
        }
        return;
      }
      clear();
      if (old) await send({ op: 'leave', id: old.id, resume: false });
    },
    [clear],
  );
  useEffect(() => {
    const lose = () => {
      void leave().catch(() => { });
    };
    const hide = () => {
      if (document.hidden) {
        if (peer.current?.take) recover.current = peer.current.id;
        lose();
      } else if (recover.current) setRetry((i) => i + 1);
    };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', hide);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', hide);
      document.removeEventListener('visibilitychange', hide);
      lose();
    };
  }, [leave]);
  const connect = (take: boolean, tab?: string, request?: string, prior?: string) =>
    attempt(async () => {
      const old = peer.current;
      recover.current = undefined;
      if (tab) {
        if (!old?.take) return;
        returning.current = true;
        try {
          await pending.current;
          if (peer.current !== old) return;
          clear();
        } finally {
          returning.current = false;
        }
      } else await leave();
      const ticket = ++generation.current;
      const { id } = await send<{ id: string; }>(
        tab
          ? { op: 'switch', id: old!.id, tab }
          : { op: 'connect', take, width: take ? phoneWidth() : undefined, request, recover: prior },
      );
      if (generation.current !== ticket) {
        await send({ op: 'leave', id, resume: false });
        return;
      }
      seq.current = 0;
      peer.current = { id, take };
      setLink(peer.current);
    });
  useEffect(() => {
    const previous = recover.current;
    if (previous && !document.hidden) void connect(true, undefined, undefined, previous);
  }, [retry]);
  useEffect(() => {
    if (!link) return;
    let after = 0,
      version = '';
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      if (abort.signal.aborted || !link) return;
      try {
        const res = await requestRaw(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abort.signal,
          body: JSON.stringify({ op: 'frame', id: link.id, after }),
        });
        if (!res.ok || !res.response.ok) {
          if (link.take && peer.current === link && !document.hidden && !returning.current) {
            recover.current = link.id;
            clear();
            setRetry((i) => i + 1);
            return;
          }
          throw new Error('This view ended. Another device may have taken control.');
        }
        const response = res.response;
        const marker = response.headers.get('X-View-Controls') || '';
        if (link.take && marker !== version) {
          version = marker;
          const data = marker === '/' ? {} : await send<Controls>({ op: 'controls', id: link.id });
          if (peer.current !== link) return;
          setControls(data ?? {});
        }
        if (response.status === 200) {
          const blob = await response.blob();
          if (blob.type !== 'image/jpeg') throw new Error('Frame unavailable.');
          const src = URL.createObjectURL(blob);
          const img = new Image();
          img.src = src;
          try {
            await img.decode();
          } catch {
            URL.revokeObjectURL(src);
            throw new Error('Unreadable frame.');
          }
          if (abort.signal.aborted || peer.current !== link) {
            URL.revokeObjectURL(src);
            return;
          }
          const old = shown.current;
          shown.current = src;
          after = Number(response.headers.get('X-View-Seq'));
          setDisplay({
            src,
            site: response.headers.get('X-View-Site'),
            epoch: Number(response.headers.get('X-View-Epoch')),
            seq: after,
          });
          if (old) URL.revokeObjectURL(old);
        }
        if (!abort.signal.aborted) timer = setTimeout(() => void tick(), link.take ? 175 : 400);
      } catch (err) {
        if (!abort.signal.aborted && peer.current === link) {
          clear();
          setError(reason(err));
        }
      }
    }
    void tick();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [link, clear]);
  function input(event: Message) {
    if (returning.current || !display || !link?.take || link !== peer.current) return;
    const previous = lastText.current;
    if (
      event.kind === 'text' &&
      previous &&
      !previous.sent &&
      String(previous.event.text).length + String(event.text).length <= 1024
    ) {
      previous.event.text = String(previous.event.text) + String(event.text);
      return;
    }
    const piece = { event, sent: false };
    lastText.current = event.kind === 'text' ? piece : undefined;
    setError('');
    const body = { op: 'input', id: link.id, epoch: display.epoch, seq: ++seq.current, event };
    pending.current = pending.current
      .then(async () => {
        piece.sent = true;
        if (peer.current === link) {
          const result = await request(endpoint, { method: 'POST', body: JSON.stringify(body) });
          if (!result.ok) throw new Error(result.error || 'Input unavailable. Select the field again.');
        }
      })
      .catch((err) => {
        if (peer.current === link) {
          setError(reason(err));
          lastText.current = undefined;
        }
      });
  }
  return { controls, continued, link, display, busy, error, connect, input, attempt, leave };
}
