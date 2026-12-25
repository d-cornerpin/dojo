// The wait while a sign-in window is open: asks for the accounts every three seconds, one request at a time,
// until the new or re-verified account shows up or the sign-in runs out. An ended wait ignores late answers.
import { useCallback, useEffect, useState } from 'react';
import * as api from '../lib/api';
import { Button, Note } from '../components/ui';

interface PolledAccount { id: string; kind: 'agent' | 'user'; connected: boolean; lastVerified: string | null }
interface Attempt { key: string; kind: PolledAccount['kind']; arrived: (accounts: PolledAccount[]) => boolean }

const SIGN_IN_VALID_MS = 10 * 60_000;   // how long the server takes the sign-in back

export function useAccountConnecting<S extends { accounts: PolledAccount[] }>(statusPath: string, onStatus: (status: S) => void) {
  const [connecting, setConnecting] = useState<Attempt | null>(null);
  const [addresses, setAddresses] = useState(new Map<Attempt, string>());   // each attempt's, so a late one hides none
  const [lapsed, setLapsed] = useState<Attempt | null>(null);
  // Ends that attempt only, so what comes back for an older one leaves a newer one waiting.
  const end = useCallback((attempt: Attempt) => setConnecting(now => (now === attempt ? null : now)), []);

  useEffect(() => {
    if (!connecting) return;
    let live = true;
    const until = Date.now() + SIGN_IN_VALID_MS;
    const poll = async () => {
      const over = Date.now() >= until;   // noted first: only a question asked after the time is up may end the wait
      const data = await api.request<S>(statusPath);
      if (!live) return;
      if (data.ok) {
        onStatus(data.data);
        if (connecting.arrived(data.data.accounts)) return end(connecting);
        if (over) { setLapsed(connecting); return end(connecting); }
      }
      next = setTimeout(poll, 3000);
    };
    let next = setTimeout(poll, 3000);
    return () => { live = false; clearTimeout(next); };
  }, [connecting, statusPath, onStatus, end]);

  const begin = (attempt: Attempt) => { setConnecting(attempt); setLapsed(null); return attempt; };
  // `key` is `add:<kind>` for a new account, the account's id for a reconnect.
  const awaitNew = (kind: PolledAccount['kind'], accounts: PolledAccount[]) => {
    const had = new Set(accounts.filter(a => a.connected).map(a => a.id));
    return begin({ key: `add:${kind}`, kind, arrived: now => now.some(a => a.kind === kind && a.connected && !had.has(a.id)) });
  };
  const awaitAgain = (account: PolledAccount) => begin({
    key: account.id,
    kind: account.kind,
    arrived: now => now.some(a => a.id === account.id && a.connected && a.lastVerified !== account.lastVerified),
  });

  const opened = (attempt: Attempt, url: string) => setAddresses(all => new Map(all).set(attempt, url));
  // What a kind's card says about its sign-in, open or folded: the way on while it waits, or that it ran out.
  const signInLine = (kind: PolledAccount['kind']) => {
    if (lapsed?.kind === kind) return <Note kind="error">Not signed in. Try again.</Note>;
    if (connecting?.kind !== kind) return null;
    const url = addresses.get(connecting);
    if (!url) return null;
    return (
      <p className="t-desc">
        Finish in the window that opened, or{' '}
        <a href={url} target="_blank" rel="noopener noreferrer" className="link">continue here</a>
        {' '}<Button kind="word" small onClick={() => end(connecting)}>Cancel</Button>
      </p>
    );
  };

  return { connecting, awaitNew, awaitAgain, end, opened, signInLine };
}
