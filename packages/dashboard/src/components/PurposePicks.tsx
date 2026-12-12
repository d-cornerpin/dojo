import { useEffect, useState } from 'react';
import * as api from '../lib/api';
import { ChoiceChips } from './ChoiceChips';
import { STARTER_ROUTINES, starterSentence } from './StarterRoutines';

/** Whether a starter's need is met by the reach report: a need no starter without
 *  one has is always met; a load that failed or is still pending meets none. */
function needMet(reach: api.ReachResponse | null, need?: 'mail' | 'calendar'): boolean {
  if (!need) return true;
  if (!reach) return false;
  return need === 'mail'
    ? reach.channels.some((c) => c.name === 'email' && c.configured)
    : reach.integrations.some((i) => (i.name === 'google' || i.name === 'microsoft') && i.connected);
}

export function PurposePicks({ onPick }: { onPick: (sentence: string) => void }) {
  // What is connected, loaded once on mount; `null` while loading and after any
  // failed load, so a pick that needs a connection never promises what cannot work.
  const [reach, setReach] = useState<api.ReachResponse | null>(null);
  useEffect(() => {
    void Promise.resolve(api.getReach()).then((r) => {
      setReach(r && r.ok && Array.isArray(r.data?.channels) && Array.isArray(r.data?.integrations) ? r.data : null);
    }).catch(() => setReach(null));
  }, []);
  return (
    <>
      <p className="text-sm text-secondary mt-3">Or start with one of these:</p>
      <ChoiceChips
        options={STARTER_ROUTINES.filter((s) => needMet(reach, s.needs)).map((s) => ({ label: s.label, sentence: s.sentence ?? starterSentence(s) }))}
        onPick={onPick}
      />
    </>
  );
}