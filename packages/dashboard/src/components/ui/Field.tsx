import { useRef, type ReactNode } from 'react';
import { Button } from './Button';
import { Icon } from './Icon';

/** A control under its name, with one line of help below when the name does not explain itself. */
export const Field = ({ label, help, className = '', children }: {
  label: ReactNode; help?: ReactNode; className?: string; children: ReactNode;
}) => (
  <div className={`field ${className}`}>
    <label><span className="t-field">{label}</span>{children}</label>
    {help && <p className="t-desc">{help}</p>}
  </div>
);

/** The search of a page, with its own way back to everything. */
export const Search = ({ label, value, onChange }: { label: string; value: string; onChange: (words: string) => void }) => {
  const field = useRef<HTMLInputElement>(null);
  return (
    <div className="search">
      <Icon name="search" />
      <input ref={field} type="search" aria-label={label} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} />
      {value && <Button kind="icon" tip="Clear search" onClick={() => { onChange(''); field.current?.focus(); }}><Icon name="x" /></Button>}
    </div>
  );
};
