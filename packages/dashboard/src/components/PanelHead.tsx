import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from './ui';

/** The header every panel starts with: where you are, the way back when the panel was opened from another, the actions. */
export const PanelHead = ({ title, meta, back, children }: {
  title: ReactNode;
  meta?: ReactNode;
  back?: { to: string; label: string };
  children?: ReactNode;
}) => (
  <header className="phead">
    {back && <Link to={back.to} className="phead__back"><Icon name="back" small /> Back to {back.label}</Link>}
    <h2 id="page-title" className="t-page">{title}</h2>
    {meta != null && <span className="t-desc">{meta}</span>}
    {children && <div className="phead__actions">{children}</div>}
  </header>
);
