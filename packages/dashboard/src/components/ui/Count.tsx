/** How many are new, in a pill; nothing at none. */
export const Count = ({ n }: { n: number }) =>
  n > 0 ? <span className="count" role="img" aria-label={`${n} new`}>{n}</span> : null;

/** There is something new, without saying how much. */
export const NewDot = () => <i className="newdot" role="img" aria-label="New" />;
