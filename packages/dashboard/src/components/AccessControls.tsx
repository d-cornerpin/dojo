// What the access forms share: a named switch over one grant, and its "everything or only these" half.
// Nothing here knows what a grant is; it renders and calls back.

import { Choice } from './ui';

/** The long index labels carry a parenthetical for the prompt; the checkbox
 *  shows the name and the parenthetical becomes its hint. */
export const splitLabel = (label: string): { name: string; hint: string | null } => {
  const at = label.indexOf(' (');
  return at === -1 ? { name: label, hint: null } : { name: label.slice(0, at), hint: label.slice(at + 2, -1) };
};

/** An "everything / only these" sub-option with its list box. */
export const Scope = ({ id, allLabel, someLabel, isAll, list, onAll, onList, placeholder }: {
  id: string; allLabel: string; someLabel: string; isAll: boolean; list: string;
  onAll: (v: boolean) => void; onList: (v: string) => void; placeholder: string;
}) => (
  <>
    <Choice<'all' | 'some'>
      label={allLabel}
      value={isAll ? 'all' : 'some'}
      options={[{ v: 'all', l: allLabel }, { v: 'some', l: someLabel }]}
      onChange={(v) => onAll(v === 'all')}
    />
    {!isAll && (
      <input
        id={id}
        aria-label={someLabel}
        value={list}
        placeholder={placeholder}
        onChange={(e) => onList(e.target.value)}
      />
    )}
  </>
);
