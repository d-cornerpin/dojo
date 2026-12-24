// What every step of the setup wizard and of the import wizard is made of.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

/** Where you are: a dot a step, the present one long. */
export const StepDots = ({ count, at, name }: { count: number; at: number; name: string }) => (
  <div className="stepdots" role="img" aria-label={`Step ${at + 1} of ${count}: ${name}`}>
    {Array.from({ length: count }, (_, i) => <i key={i} data-on={i === at} />)}
  </div>
);

/** One line that says what the step is for, and its card. */
export const StepBody = ({ lead, children }: { lead: ReactNode; children: ReactNode }) => (
  <div className="space-y-4">
    <p className="t-body text-ink-2 text-center">{lead}</p>
    <div className="card space-y-4">{children}</div>
  </div>
);

/** What the wizard gives a step: its form's name, whether it is on the screen, and its ways to report. */
export type StepProps = {
  formId?: string; shown?: boolean; onReady?: (ready: boolean) => void; onBusy?: (busy: boolean) => void; onSaved?: () => void;
};

/** The form that Next submits, around the step's card when it has a `lead`. It saves what changed and goes on;
 *  a `save` that answers false has said why, and the page stays. */
export const StepForm = ({ formId, lead, ready, saved, save, onReady, onBusy, onSaved, children }: StepProps & {
  lead?: ReactNode; ready: boolean; saved: boolean; save: () => Promise<boolean>; children?: ReactNode;
}) => {
  const [saving, setSaving] = useState(false);
  const pressed = useRef<HTMLElement | null>(null);   // set while a save runs: where the keyboard was
  useEffect(() => { onReady?.(ready); }, [ready, onReady]);

  // What is off while a save runs loses the keyboard; a page that stays gets it back.
  useEffect(() => {
    if (saving) return;
    if (document.activeElement === document.body) pressed.current?.focus();
    pressed.current = null;
  }, [saving]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || pressed.current) return;
    if (!saved) {
      pressed.current = document.activeElement as HTMLElement | null ?? document.body;
      setSaving(true);
      onBusy?.(true);
      const done = await save().finally(() => { setSaving(false); onBusy?.(false); });
      if (!done) return;
    }
    onSaved?.();
  };
  return (
    <form id={formId} onSubmit={submit}>
      <fieldset disabled={saving} className="min-w-0">{lead ? <StepBody lead={lead}>{children}</StepBody> : children}</fieldset>
    </form>
  );
};
