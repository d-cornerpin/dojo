import type { ReactNode } from 'react';

/** A control under its name, with one line of help below when the name does not explain itself. */
export const Field = ({ label, help, className = '', children }: {
  label: ReactNode; help?: ReactNode; className?: string; children: ReactNode;
}) => (
  <div className={`field ${className}`}>
    <label><span className="t-field">{label}</span>{children}</label>
    {help && <p className="t-desc">{help}</p>}
  </div>
);
