// What the rows of the Dojo tab share: a row that opens by itself when it needs the person, a save that says how it
// went, and the number field built on both.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { ApiResponse } from '@dojo/shared';
import * as api from '../../lib/api';
import { useGuardedLoad } from '../../lib/load-guard';
import { Dots, Icon, LoadFailed, Note, Row } from '../ui';

/** For a `Row`: folded until its name is pressed, or until something in it needs the person; a new `count` opens it again. */
export const useFold = (needs = false, count = 0) => {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (needs) setOpen(true); }, [needs, count]);
  return { fold: { open, onToggle: () => setOpen(!open) }, setOpen };
};

/** `saved` holds for two seconds; `refusals` counts them, so that each one opens its row. */
export const useSave = () => {
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refusals, setRefusals] = useState(0);
  useEffect(() => {
    if (!saved) return undefined;
    const t = setTimeout(() => setSaved(false), 2000);
    return () => clearTimeout(t);
  }, [saved]);
  const settle = useCallback((reason: string | null) => {
    setError(reason);
    if (reason !== null) setRefusals((n) => n + 1);
  }, []);
  const save = useCallback(async (send: () => Promise<ApiResponse<unknown>>): Promise<boolean> => {
    const res = await send();
    setSaved(res.ok);
    settle(res.ok ? null : res.error);
    return res.ok;
  }, [settle]);
  return { saved, error, refusals, save, settle };
};

export const Saved = () => <span role="status" className="text-good"><Icon name="check" small /><span className="sr-only">Saved</span></span>;

/** One whole number from 1 to `max`, saved when the person leaves the field or presses Enter. Nothing is offered, and so nothing saved, until the stored value was read. */
export const NumberRow = ({ name, setting, fallback, max, means, needs = false, children }: {
  name: string; setting: string; fallback: number; max: number; means: string; needs?: boolean; children?: ReactNode;
}) => {
  const load = useGuardedLoad<string | null>(setting, async (key) => {
    const r = await api.getSetting(key);
    return r.ok ? { ok: true, data: r.data.value } : r;
  });
  const [typed, setTyped] = useState<string | null>(null);
  const { saved, error, refusals, save, settle } = useSave();
  const failed = load.status === 'failed';
  const { fold } = useFold(failed || error !== null || needs, refusals);
  const stored = load.data || String(fallback);
  const value = typed ?? stored;
  const fits = (v: string): boolean => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= max;

  const finish = async () => {
    if (value === stored) { settle(null); return; }
    if (!fits(value)) { setTyped(null); settle(`Not saved: it takes a whole number from 1 to ${max}.`); return; }
    if (await save(() => api.setSetting(setting, value))) load.adopt(value);
  };

  return (
    <Row name={name} risk={needs} {...fold} control={<>
      {saved && <Saved />}
      {load.status === 'loading' && <Dots />}
      {load.status === 'ready' && (
        <input type="number" min={1} max={max} value={value} aria-label={name} aria-invalid={!fits(value)} data-tip={`1 to ${max}`}
          onChange={(e) => setTyped(e.target.value)} onBlur={() => { void finish(); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      )}
    </>}>
      {failed ? <LoadFailed what="this setting" error={load.error} onRetry={load.reload} /> : <p className="t-desc">{means}</p>}
      {error && <Note kind="error">{error}</Note>}
      {children}
    </Row>
  );
};
