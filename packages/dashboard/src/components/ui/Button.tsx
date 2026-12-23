import { Children, isValidElement, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Icon } from './Icon';

export type ButtonKind = 'main' | 'quiet' | 'word' | 'danger' | 'icon';

/** Loading, and inside a busy button: three dots, never a changed word. */
export const Dots = () => <span className="dots" aria-hidden="true"><i /><i /><i /></span>;

const onlyIcon = (children: ReactNode): boolean => {
  const all = Children.toArray(children);
  return all.length === 1 && isValidElement(all[0]) && all[0].type === Icon;
};

/** The one button. `main` once a page, card or dialog; `small` only inside a card or a row.
 *  `tip` is what the tooltip says; a button that holds only an icon is a circle, and there the tip is its name too. */
export const Button = ({ kind = 'quiet', small, busy, tip, className, disabled, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: ButtonKind; small?: boolean; busy?: boolean; tip?: string;
}) => {
  const round = kind === 'icon' || onlyIcon(children);
  return (
    <button
      type="button"
      aria-label={round ? tip : undefined}
      {...rest}
      className={['btn', `btn--${kind}`, small && 'btn--s', round && 'btn--round', className].filter(Boolean).join(' ')}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      data-tip={tip}
    >
      {busy ? <><span className="btn__label">{children}</span><Dots /></> : children}
    </button>
  );
};
