import { Button } from './ui';

/** Under an owner's bubble: the offer to take a waiting send back, then the mark that says it
 *  was taken back. Nothing is ever deleted, so "taken back" is a mark on the bubble. */
export const TakeBackPill = ({ waiting, calledOff, onTakeBack }: {
  waiting: boolean; calledOff: boolean; onTakeBack: () => void;
}) => {
  if (calledOff) return <span className="badge mt-1">Called off</span>;
  if (!waiting) return null;
  return <Button small className="mt-1" onClick={onTakeBack}>Waiting · Take back</Button>;
};
