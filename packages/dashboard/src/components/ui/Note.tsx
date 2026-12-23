import type { HTMLAttributes, ReactNode } from 'react';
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

/** What could not be loaded, why, and the way to ask again. */
export const LoadFailed = ({ what, error, onRetry }: {
  what: string; error?: string | null; onRetry: () => void;
}) => (
  <Note kind="error">
    Could not load {what}{error ? `: ${error.replace(/\.$/, '')}` : ''}.{' '}
    <button type="button" className="link" onClick={onRetry}>Retry</button>
  </Note>
);

export const Loading = ({ className = '' }: { className?: string }) => (
  <div className={`loading ${className}`} role="status"><Dots /><span className="sr-only">Loading...</span></div>
);
