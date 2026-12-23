import type { ReactNode } from 'react';
import { useEscape } from '../lib/escape';

/** A small "are you sure" drawn inside a card, a row or a panel. While it shows, Escape takes it back and nothing else.
 *  With no class it adds no box of its own. */
export const Question = ({ onCancel, className = 'contents', children }: { onCancel: () => void; className?: string; children: ReactNode }) => {
  useEscape(true, onCancel);
  return <div className={className} onClick={(e) => e.stopPropagation()}>{children}</div>;
};
