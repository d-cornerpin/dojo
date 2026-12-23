import { useRef, useState, type SelectHTMLAttributes } from 'react';
import { Icon } from './Icon';
import { Popup } from './Popup';

/** From how many choices on the list starts with a search field. */
const LONG = 10;
const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;

/** The one pulldown. Underneath it is the browser's own select, so forms, labels and screen readers know it; with a
 *  mouse or the keyboard the Dojo's own list opens, under a finger the phone's own picker does. `plain` is for a row
 *  that names it: the value at the right, without a box. */
export const Select = ({ className = '', plain, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { plain?: boolean }) => {
  const select = useRef<HTMLSelectElement>(null);
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState('');
  const show = () => { setFind(''); setOpen(true); };

  const pick = (value: string) => {
    setOpen(false);
    select.current!.focus();
    if (value === select.current!.value) return;
    setValue.call(select.current, value);
    select.current!.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const all = open ? [...select.current!.options] : [];
  const shown = all.filter((o) => !o.hidden && o.text.toLowerCase().includes(find.trim().toLowerCase()));
  const group = (o?: HTMLOptionElement): string => (o?.parentElement instanceof HTMLOptGroupElement ? o.parentElement.label : '');

  return (
    <span className={`select ${plain ? 'select--plain' : ''} ${className}`} onClick={(e) => e.stopPropagation()}>
      <select
        {...rest}
        ref={select}
        onPointerDown={(e) => { if (e.pointerType !== 'touch') e.currentTarget.dataset.own = 'yes'; else delete e.currentTarget.dataset.own; }}
        onMouseDown={(e) => {
          if (!e.currentTarget.dataset.own) return;
          e.preventDefault();
          e.currentTarget.focus();
          if (open) setOpen(false); else show();
        }}
        onKeyDown={(e) => { if (['ArrowDown', 'ArrowUp', ' ', 'Enter'].includes(e.key)) { e.preventDefault(); show(); } }}
      />
      <Icon name="down" small />
      {open && (
        <Popup anchor={select.current!} role="listbox" label={rest['aria-label']} onClose={() => setOpen(false)}>
          {all.length > LONG && <input type="search" placeholder="Search" aria-label="Search the list" value={find} onChange={(e) => setFind(e.target.value)} />}
          {shown.map((o, i) => (
            <div key={`${o.index}`} role="presentation">
              {group(o) && group(o) !== group(shown[i - 1]) && <div className="t-label popup__group">{group(o)}</div>}
              <button type="button" role="option" aria-selected={o.selected} disabled={o.disabled} onClick={() => pick(o.value)}>
                <span>{o.text}</span>
                {o.selected && <Icon name="check" small />}
              </button>
            </div>
          ))}
          {shown.length === 0 && <p className="t-desc popup__group">Nothing by that name.</p>}
        </Popup>
      )}
    </span>
  );
};
