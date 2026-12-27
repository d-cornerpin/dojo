/** How many are new, or are what `what` says, in a pill; nothing at none. */
export const Count = ({ n, what = 'new' }: { n: number; what?: string }) =>
  n > 0 ? <span className="count" role="img" aria-label={`${n} ${what}`}>{n}</span> : null;

/** There is something new, without saying how much. */
export const NewDot = () => <i className="newdot" role="img" aria-label="New" />;
