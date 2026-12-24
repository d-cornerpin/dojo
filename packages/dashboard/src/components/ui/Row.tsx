import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
import { Switch } from './Switch';

/** A setting, or any line in a card: its name left, one control right. `children` stand under it. A row with
 *  `onToggle` has more behind it: a small arrow says so, and its name opens it in place. `title` is for the row whose
 *  name is the title of its card. */
export const Row = ({ name, title, help, control, risk, open, onToggle, children }: {
  name: string; title?: boolean; help?: string; control?: ReactNode; risk?: boolean; open?: boolean; onToggle?: () => void; children?: ReactNode;
}) => {
  const words = (
    <>
      <span className={title ? 't-title' : 't-field'}>{name}</span>
      {risk && <Icon name="alert" small className="text-warn" />}
      {onToggle && <Icon name={open ? 'down' : 'right'} small className="text-ink-4" />}
    </>
  );
  return (
    <div className="row">
      <div className="row__line">
        <div className="row__name">
          {onToggle ? <button type="button" aria-expanded={open} onClick={onToggle}>{words}</button> : <div>{words}</div>}
          {help && <p className="t-desc">{help}</p>}
        </div>
        {control}
      </div>
      {(!onToggle || open) && children && <div className="row__more">{children}</div>}
    </div>
  );
};

/** For a `Row`: folded until its name is pressed, or until something in it needs the person; a new `count` opens it again. */
export const useFold = (needs = false, count = 0) => {
  const [open, setOpen] = useState(needs);
  useEffect(() => { if (needs) setOpen(true); }, [needs, count]);
  return { fold: { open, onToggle: () => setOpen(!open) }, setOpen };
};

/** A yes or no that acts at once; `children` show while it is on. `label` says more than the name where the name
 *  alone would not tell two rows apart. */
export const SwitchRow = ({ name, label = name, help, risk, on, disabled, onChange, children }: {
  name: string; label?: string; help?: string; risk?: boolean; on: boolean; disabled?: boolean; onChange: (on: boolean) => void; children?: ReactNode;
}) => (
  <Row name={name} help={help} risk={risk} control={<Switch label={label} on={on} disabled={disabled} onChange={onChange} />}>
    {on && children}
  </Row>
);
