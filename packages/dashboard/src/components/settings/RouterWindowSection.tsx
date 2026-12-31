// Settings → The Router tab: the one window every automatic pick runs at.
//
// ONE slider for the whole router. Its top is the smallest window among the
// router's light, standard and heavy models (the server measures it: `router/router-window.ts`), so
// every model the router picks runs at the same window and a switch between tiers never shrinks what
// an agent remembers. Its low end is measured too: below it, the named automatic agent's instructions
// and tools alone would not fit. Saved on release through the existing settings door, like the voice
// sliders (`VoiceTab.tsx`).

import { useEffect, useRef, useState } from 'react';
import * as api from '../../lib/api';
import { Note, Saved } from '../ui';

export interface RouterWindowData {
  tokens: number;
  floorTokens: number;
  floorModelName: string;
  minTokens: number;
  minAgentName: string | null;
  /** Agents whose measurement failed on the server (left out of the low end). */
  unmeasuredAgentNames?: string[];
}

const k = (tokens: number): string => `${Math.round(tokens / 1000)}k`;

export const RouterWindowSection = ({ routerWindow }: { routerWindow: RouterWindowData | null }) => {
  const [value, setValue] = useState(routerWindow?.tokens ?? 0);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The window the server holds right now (the prop is only the value at load; a save changes what is stored).
  const stored = useRef(routerWindow?.tokens ?? 0);
  useEffect(() => { stored.current = routerWindow?.tokens ?? 0; setValue(routerWindow?.tokens ?? 0); }, [routerWindow?.tokens]);

  // The position last released; one save runs at a time and takes it up again if the handle moved meanwhile.
  const wanted = useRef(0);
  const saving = useRef(false);

  const save = async (): Promise<void> => {
    if (routerWindow === null) return;
    wanted.current = value;
    if (saving.current) return;
    saving.current = true;
    while (wanted.current !== stored.current) {
      const sent = wanted.current;
      setError(null); setSaved(false);
      // At the top the window is unset (the server reads '' as unset and follows the floor), so a release
      // that returns here keeps "unset = the top" instead of pinning today's floor as a fixed number.
      const res = await api.setSetting('router.context_window', sent >= routerWindow.floorTokens ? '' : String(sent));
      if (!res.ok) { setError(res.error); setValue(stored.current); break; }
      stored.current = sent; setSaved(true); setTimeout(() => setSaved(false), 1500);
    }
    saving.current = false;
  };

  return (
    <div className="card space-y-3">
      <h3 className="t-title">Context window for automatic choice</h3>
      {routerWindow === null ? (
        <p className="t-desc mt-1.5">No models are on the light, standard or heavy tier yet. Add one to a tier.</p>
      ) : (
        <>
          <p className="t-desc">One memory size for every automatic pick. The smallest model sets the top.</p>
          <div className="flex items-center gap-3">
            <input
              type="range"
              aria-label="Context window for automatic choice"
              min={Math.min(routerWindow.minTokens, routerWindow.floorTokens)} max={routerWindow.floorTokens}
              value={value}
              onChange={(e) => { setValue(Number(e.target.value)); setError(null); }}
              onMouseUp={() => void save()}
              onTouchEnd={() => void save()}
              onKeyUp={() => void save()}
              className="flex-1"
            />
            {saved && <Saved />}
          </div>
          {error && <Note kind="error">{error}</Note>}
          <p className="t-body text-ink break-words">{k(value)}: the smallest model on the router is {routerWindow.floorModelName} ({k(routerWindow.floorTokens)})</p>
          {routerWindow.minAgentName && routerWindow.minTokens > routerWindow.floorTokens && (
            <Note kind="warn">
              {routerWindow.minAgentName} needs more room than {routerWindow.floorModelName} has; it cannot run on automatic until that model is raised or taken off the router.
            </Note>
          )}
          {routerWindow.minAgentName && routerWindow.minTokens <= routerWindow.floorTokens && (
            <p className="t-desc mt-1.5">
              The lowest setting, {k(routerWindow.minTokens)}, is the least {routerWindow.minAgentName} can run in.
            </p>
          )}
          {(routerWindow.unmeasuredAgentNames ?? []).length > 0 && (
            <p className="t-desc mt-1.5">
              Could not measure {(routerWindow.unmeasuredAgentNames ?? []).join(', ')}; the lowest setting leaves {(routerWindow.unmeasuredAgentNames ?? []).length === 1 ? 'it' : 'them'} out.
            </p>
          )}
        </>
      )}
    </div>
  );
};
