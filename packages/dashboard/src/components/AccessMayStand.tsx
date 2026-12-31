import { Note } from './ui';

/** Shown after a disconnect: the Dojo forgot its key, but does not cancel its access on the provider's side. */
export const AccessMayStand = ({ who, at, page }: { who: string; at: string; page: string }) => (
  <Note kind="warn">
    {who} is disconnected from this Dojo, but the Dojo&apos;s access may still stand at {at}. To remove it there, open{' '}
    <a href={page} target="_blank" rel="noopener noreferrer" className="link break-all">{page}</a>. That also signs out
    every other Dojo that uses the same account.
  </Note>
);
