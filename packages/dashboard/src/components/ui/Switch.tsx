/** On or off, at once. A yes or no that is saved with a form is a Check. */
export const Switch = ({ label, on, onChange, disabled, tip }: {
  label: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean; tip?: string;
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    disabled={disabled}
    data-tip={tip}
    className="switch"
    onClick={(e) => { e.stopPropagation(); onChange(!on); }}
  />
);

/** A checkbox with its name and an optional second line. */
export const Check = ({ label, hint, checked, onChange, disabled }: {
  label: string; hint?: string | null; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean;
}) => (
  <label className="check">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    <span>
      {label}
      {hint && <span className="t-desc block">{hint}</span>}
    </span>
  </label>
);
