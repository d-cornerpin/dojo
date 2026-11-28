// The shared "wait for the restarted server" step of Update Now and Rollback. Reloads the page
// when the expected version is up, returns the server's failure message or null, aborts on unmount.
import { useState } from 'react';
import { waitForRestart } from './wait-for-restart';
import { useUnmountSignal } from './use-unmount-signal';

export function useRestartWait() {
  const [status, setStatus] = useState<string | null>(null);
  const closeSignal = useUnmountSignal();

  const follow = async (expectedVersion: string | null, previousVersion: string | null, kind?: 'update' | 'rollback'): Promise<string | null> => {
    const outcome = await waitForRestart({ expectedVersion, previousVersion, kind, signal: closeSignal(), onStatus: setStatus });
    if (outcome.state === 'ready') { window.location.reload(); return null; }
    setStatus(null);
    return outcome.state === 'failed' ? outcome.message : null;
  };
  return { status, follow };
}
