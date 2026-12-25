// The shared "wait for the restarted server" step of Update Now and Rollback. Reloads the page
// when the expected version is up, returns the server's failure message or null, aborts on unmount.
import { useState } from 'react';
import * as api from './api';
import { waitForRestart } from './wait-for-restart';
import { useUnmountSignal } from './use-unmount-signal';

export function useRestartWait() {
  const [status, setStatus] = useState<string | null>(null);
  const closeSignal = useUnmountSignal();

  const follow = async (
    expectedVersion: string | null, previousVersion: string | null, kind?: 'update' | 'rollback', onWaiting?: (waiting: boolean) => void,
  ): Promise<string | null> => {
    const signal = closeSignal();
    // The process that answered the press: a later answer from another one means a restart happened.
    const before = await api.getVersion().catch(() => null);
    const previousStartedAt = before?.ok ? before.data.startedAt : undefined;
    const outcome = await waitForRestart({ expectedVersion, previousVersion, previousStartedAt, kind, signal, onStatus: setStatus, onWaiting });
    if (outcome.state === 'ready') { window.location.reload(); return null; }
    setStatus(null);
    return outcome.state === 'failed' ? outcome.message : null;
  };
  return { status, follow };
}
