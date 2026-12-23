import { Fragment, useRef, useState, type ReactNode } from 'react';
import { Button, type ButtonKind } from './Button';
import { Icon } from './Icon';
import { Popup } from './Popup';

/** `on` says whether an entry of a choice is the chosen one; `line` starts a new group above the entry. */
export type MenuItem = { label: string; onPick: () => void; danger?: boolean; off?: boolean; on?: boolean; line?: boolean };

/** Lesser actions behind one quiet button: the three dots, or the words given as children. */
export const Menu = ({ label, items, kind = 'icon', small, disabled, children }: {
  label: string; items: MenuItem[]; kind?: ButtonKind; small?: boolean; disabled?: boolean; children?: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLSpanElement>(null);
  return (
    <span ref={button} className="inline-flex" onClick={(e) => e.stopPropagation()}>
      <Button kind={kind} small={small} tip={label} disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {children ?? <Icon name="more" />}
      </Button>
      {open && (
        <Popup anchor={button.current!.firstElementChild as HTMLElement} role="menu" label={label} onClose={() => setOpen(false)}>
          {items.map((item) => (
            <Fragment key={item.label}>
              {item.line && <hr />}
              <button
                type="button"
                role={item.on === undefined ? 'menuitem' : 'menuitemradio'}
                aria-checked={item.on}
                disabled={item.off}
                data-danger={item.danger}
                onClick={() => { setOpen(false); item.onPick(); }}
              >
                <span>{item.label}</span>
                {item.on && <Icon name="check" small />}
              </button>
            </Fragment>
          ))}
        </Popup>
      )}
    </span>
  );
};
