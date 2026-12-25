import { formatDate, fullDate } from '../../lib/dates';

/** The moment something happened, in the one short form; its hint has the full time. */
export const When = ({ at }: { at: string | null | undefined }) => (
  <time data-tip={fullDate(at)}>{formatDate(at)}</time>
);
