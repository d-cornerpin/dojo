import { useEffect, useRef, type ReactNode } from 'react';
import { useEscape } from '../../lib/escape';
import { Button } from './Button';

/** "Are you sure", drawn in the card or row it is about, under a line. Escape takes it back and nothing else.
 *  `children` stand between the question and its two answers. */
export const Question = ({ ask, yes, safe, busy, onYes, onCancel, children }: {
  ask: ReactNode; yes: string; safe?: boolean; busy?: boolean; onYes: () => void; onCancel: () => void; children?: ReactNode;
}) => {
  useEscape(true, onCancel);
  const box = useRef<HTMLDivElement>(null);
  // Asked from the lowest row of a scrolled page or window, it would stand below the edge.
  useEffect(() => { box.current?.scrollIntoView?.({ block: 'nearest' }); }, []);
  return (
    <div ref={box} className="question" onClick={(e) => e.stopPropagation()}>
      <span>{ask}</span>
      {children}
      <div className="flex gap-1 ml-auto">
        <Button kind="word" small onClick={onCancel}>Cancel</Button>
        <Button kind={safe ? 'main' : 'danger'} small busy={busy} onClick={onYes}>{yes}</Button>
      </div>
    </div>
  );
};
