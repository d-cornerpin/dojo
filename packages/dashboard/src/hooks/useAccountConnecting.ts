// The wait while a sign-in window is open: asks for the accounts every three seconds, one request at a time,
// until the new or re-verified account shows up or two minutes pass. An ended wait ignores late answers.
import { useCallback, useEffect, useState } from 'react';
import * as api from '../lib/api';

interface PolledAccount { id: string; kind: 'agent' | 'user'; connected: boolean; lastVerified: string | null }
interface Attempt { key: string; arrived: (accounts: PolledAccount[]) => boolean }

export function useAccountConnecting<S extends { accounts: PolledAccount[] }>(statusPath: string, onStatus: (status: S) => void) {
  const [connecting, setConnecting] = useState<Attempt | null>(null);
  // Ends that attempt only, so what comes back for an older one leaves a newer one waiting.
  const end = useCallback((attempt: Attempt) => setConnecting(now => (now === attempt ? null : now)), []);

  useEffect(() => {
    if (!connecting) return;
    let live = true;
    const poll = async () => {
      const data = await api.request<S>(statusPath);
      if (!live) return;
      if (data.ok) {
        onStatus(data.data);
        if (connecting.arrived(data.data.accounts)) return end(connecting);
      }
      next = setTimeout(poll, 3000);
    };
    let next = setTimeout(poll, 3000);
    const deadline = setTimeout(() => end(connecting), 120_000);
    return () => { live = false; clearTimeout(next); clearTimeout(deadline); };
  }, [connecting, statusPath, onStatus, end]);

  const begin = (attempt: Attempt) => { setConnecting(attempt); return attempt; };
  // `key` is `add:<kind>` for a new account, the account's id for a reconnect.
  const awaitNew = (kind: PolledAccount['kind'], accounts: PolledAccount[]) => {
    const had = new Set(accounts.filter(a => a.connected).map(a => a.id));
    return begin({ key: `add:${kind}`, arrived: now => now.some(a => a.kind === kind && a.connected && !had.has(a.id)) });
  };
  const awaitAgain = (account: PolledAccount) => begin({
    key: account.id,
    arrived: now => now.some(a => a.id === account.id && a.connected && a.lastVerified !== account.lastVerified),
  });

  return { connecting, awaitNew, awaitAgain, end };
}
