import { useCallback, useEffect, useRef, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';

import { stableGrantsText } from '@dojo/shared';

// What a person typed on a page and has not saved, kept by key outside the page while the
// dashboard is open. Never for keys or passwords.
const drafts = new Map<string, unknown>();
const listeners = new Set<() => void>();
const subscribe = (on: () => void) => { listeners.add(on); return () => { listeners.delete(on); }; };
const told = () => listeners.forEach((on) => on());

export const forgetDrafts = () => { drafts.clear(); told(); };

/** useState that outlives the page; setting it back to `empty` forgets it. */
export function useDraft<T>(key: string, empty: T): [T, Dispatch<SetStateAction<T>>] {
  const emptyRef = useRef(empty);
  const read = useCallback(() => (drafts.has(key) ? drafts.get(key) as T : emptyRef.current), [key]);
  const value = useSyncExternalStore(subscribe, read);
  const set = useCallback<Dispatch<SetStateAction<T>>>((action) => {
    const next = typeof action === 'function' ? (action as (p: T) => T)(read()) : action;
    if (Object.is(next, emptyRef.current)) drafts.delete(key); else drafts.set(key, next);
    told();
  }, [key, read]);
  return [value, set];
}

/** A choice over a stored value: what was picked or typed, dropped once the stored value differs from the one under it. */
export function useEdited<T>(key: string, stored: T): [T, (next: T) => void] {
  const base = stableGrantsText(stored);
  const [typed, setTyped] = useDraft<{ value: T; base: string } | undefined>(key, undefined);
  useEffect(() => { if (typed && typed.base !== base) setTyped(undefined); }, [typed, base, setTyped]);
  const set = useCallback((value: T) => setTyped(stableGrantsText(value) === base ? undefined : { value, base }), [base, setTyped]);
  return [typed?.base === base ? typed.value : stored, set];
}
