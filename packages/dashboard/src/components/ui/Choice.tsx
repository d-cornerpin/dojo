import type { ButtonHTMLAttributes, KeyboardEvent } from 'react';

type Options<T extends string> = ReadonlyArray<{ v: T; l: string; tip?: string; off?: boolean }>;

/** Left and right walk along a row of choices. */
const walk = (e: KeyboardEvent<HTMLDivElement>): void => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const next = all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length];
  e.preventDefault();
  next?.focus();
};

/** A few choices that act at once. Given a list of values, several can be on and `onChange` names the one tapped. */
export const Choice = <T extends string>({ value, options, onChange, label, line }: {
  value: T | readonly T[]; options: Options<T>; onChange: (v: T) => void; label?: string;
  /** The entries are short enough to stay one line, however many there are. */
  line?: boolean;
}) => {
  const one = !Array.isArray(value);
  return (
    <div className={line ? 'choice choice--line' : 'choice'} role={one ? 'radiogroup' : 'group'} aria-label={label} onKeyDown={walk}>
      {options.map((o) => {
        const on = one ? value === o.v : value.includes(o.v);
        return (
          <button key={o.v} type="button" role={one ? 'radio' : undefined} aria-checked={one ? on : undefined}
            aria-pressed={one ? undefined : on} data-on={on} data-tip={o.tip} disabled={o.off} onClick={() => onChange(o.v)}>
            {o.l}
          </button>
        );
      })}
    </div>
  );
};

/** The parts of one page. */
export const Tabs = <T extends string>({ value, options, onChange, label }: {
  value: T; options: Options<T>; onChange: (v: T) => void; label?: string;
}) => (
  <div className="tabs" role="tablist" aria-label={label} onKeyDown={walk}>
    {options.map((o) => (
      <button key={o.v} type="button" role="tab" aria-selected={value === o.v} data-on={value === o.v} onClick={() => onChange(o.v)}>
        {o.l}
      </button>
    ))}
  </div>
);

/** An entry of a list that stays on the page, with any content; what is picked shows beside or below. `on`: this one. */
export const Pick = ({ on, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { on?: boolean }) => (
  <button type="button" {...rest} className={`pick ${className}`} aria-current={on || undefined} />
);
