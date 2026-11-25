// A signal that fires when the screen closes. Made inside the effect, so a dev double mount gets a live one.
import { useEffect, useRef } from 'react';

export function useUnmountSignal(): () => AbortSignal {
  const ac = useRef(new AbortController());
  useEffect(() => { const c = new AbortController(); ac.current = c; return () => c.abort(); }, []);
  return () => ac.current.signal;
}
