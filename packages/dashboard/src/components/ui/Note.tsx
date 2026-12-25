import type { HTMLAttributes } from 'react';
import { Dots } from './Button';
import { Icon, type IconName } from './Icon';

export type NoteKind = 'info' | 'good' | 'warn' | 'error';
const MARK: Record<NoteKind, IconName> = { info: 'info', good: 'check', warn: 'alert', error: 'alert' };

/** One or two lines about the place they stand in: a drawn mark, no box. */
export const Note = ({ kind = 'info', className = '', children, ...rest }: HTMLAttributes<HTMLDivElement> & { kind?: NoteKind }) => (
  <div role={kind === 'error' ? 'alert' : undefined} {...rest} className={`note note--${kind} ${className}`}>
    <Icon name={MARK[kind]} />
    <div>{children}</div>
  </div>
);

/** What could not be loaded, why, and the way to ask again. Among rows that failed together only the first says it. */
export const LoadFailed = ({ what, error, onRetry }: {
  what: string; error?: string | null; onRetry: () => void;
}) => (
  <Note kind="error">
    <span className="why">Could not load {what}{error ? `: ${error.replace(/\.$/, '')}` : ''}. </span>
    <button type="button" className="link" data-tip={error || undefined} onClick={onRetry}>Retry</button>
  </Note>
);

export const Loading = ({ inline, label = 'Loading...', className = '' }: { inline?: boolean; label?: string; className?: string }) => {
  const Box = inline ? 'span' : 'div';
  return <Box className={`${inline ? 'text-accent' : 'loading'} ${className}`} role="status" data-loading><Dots /><span className="sr-only">{label}</span></Box>;
};

export const Saved = () => <span role="status" className="text-good"><Icon name="check" small /><span className="sr-only">Saved</span></span>;
