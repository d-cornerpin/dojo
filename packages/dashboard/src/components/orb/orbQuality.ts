// One knob for how much the orb costs to render. The server holds the value;
// the localStorage mirror exists so mount can pick a mode before the fetch.

import * as api from '../../lib/api';
import type { OrbQuality } from './dojoOrbEngine';

export type OrbQualityPref = OrbQuality;

const SERVER_KEY = 'orb_quality';
const LS_KEY = 'dojo_orb_quality';

function coerce(v: unknown): OrbQualityPref | null {
  // Old stored values can say 'off'; that means the frozen orb.
  if (v === 'off') return 'static';
  return v === 'full' || v === 'lite' || v === 'static' ? v : null;
}

type Listener = (q: OrbQualityPref) => void;
const listeners = new Set<Listener>();

export function getOrbQualityCached(): OrbQualityPref {
  try {
    return coerce(localStorage.getItem(LS_KEY)) ?? 'full';
  } catch {
    return 'full';
  }
}

/** Authoritative value from the server; updates the localStorage mirror. */
export async function refreshOrbQualityFromServer(): Promise<OrbQualityPref> {
  const asked = getOrbQualityCached();
  try {
    const r = await api.getSetting(SERVER_KEY);
    if (r.ok) {
      const v = coerce(r.data.value);
      if (v && getOrbQualityCached() === asked) {   // a choice made meanwhile is newer than this answer
        showOrbQuality(v);
        return v;
      }
    }
  } catch {
    /* network error: fall back to the cached value */
  }
  return getOrbQualityCached();
}

function showOrbQuality(q: OrbQualityPref): void {
  try { localStorage.setItem(LS_KEY, q); } catch { /* ignore */ }
  listeners.forEach((l) => l(q));
}

/** Shows the choice at once and keeps it; a refused save puts the old one back and answers with the reason. */
export async function setOrbQuality(q: OrbQualityPref): Promise<string | null> {
  const before = getOrbQualityCached();
  showOrbQuality(q);
  const saved = await api.setSetting(SERVER_KEY, q);
  if (saved.ok) return null;
  if (getOrbQualityCached() === q) showOrbQuality(before);
  return saved.error;
}

export function subscribeOrbQuality(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
