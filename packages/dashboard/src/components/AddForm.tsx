import { useState, type ReactNode } from 'react';
import { Button, Icon } from './ui';

/** A list's quiet "Add": the fields open in place and close once the entry is in. */
export const AddForm = ({ label, submit = 'Add', ready, busy, onAdd, onCancel, children }: {
  label: string; submit?: string; ready: boolean; busy?: boolean;
  onAdd: () => boolean | Promise<boolean>; onCancel: () => void; children: ReactNode;
}) => {
  const [open, setOpen] = useState(ready);   // text kept from an earlier visit is shown
  if (!open) {
    return <Button kind="word" small className="self-start" onClick={() => setOpen(true)}><Icon name="plus" small /> {label}</Button>;
  }
  return (
    <div className="space-y-3" data-unsaved={ready}>
      {children}
      <div className="flex items-center gap-2">
        <Button small busy={busy} disabled={!ready} onClick={async () => { if (await onAdd()) setOpen(false); }}>{submit}</Button>
        <Button kind="word" small onClick={() => { onCancel(); setOpen(false); }}>Cancel</Button>
      </div>
    </div>
  );
};
