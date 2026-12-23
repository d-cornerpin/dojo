import type { ButtonHTMLAttributes } from 'react';

export type ButtonKind = 'main' | 'quiet' | 'word' | 'danger' | 'icon';

/** Loading, and inside a busy button: three dots, never a changed word. */
export const Dots = () => <span className="dots" aria-hidden="true"><i /><i /><i /></span>;

/** The one button. `main` once a page, card or dialog; `small` only inside a card or a row.
 *  `tip` is what the tooltip says; an icon button has no other words, so there it is its name too. */
export const Button = ({ kind = 'quiet', small, busy, tip, className, disabled, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: ButtonKind; small?: boolean; busy?: boolean; tip?: string;
}) => (
  <button
    type="button"
    aria-label={kind === 'icon' ? tip : undefined}
    {...rest}
    className={['btn', `btn--${kind}`, small && 'btn--s', className].filter(Boolean).join(' ')}
    disabled={disabled || busy}
    aria-busy={busy || undefined}
    data-tip={tip}
  >
    {busy ? <><span className="btn__label">{children}</span><Dots /></> : children}
  </button>
);
