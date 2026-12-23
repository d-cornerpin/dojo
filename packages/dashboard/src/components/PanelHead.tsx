import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

/** The header every panel starts with: where you are, the way back when the panel was opened from another, the actions. */
export const PanelHead = ({ title, meta, back, children }: {
  title: ReactNode;
  meta?: ReactNode;
  back?: { to: string; label: string };
  children?: ReactNode;
}) => (
  <header className="phead">
    {back && <Link to={back.to} className="phead__back">← Back to {back.label}</Link>}
    <h2 className="phead__title">{title}</h2>
    {meta != null && <span className="phead__meta">{meta}</span>}
    {children && <div className="phead__actions">{children}</div>}
  </header>
);
