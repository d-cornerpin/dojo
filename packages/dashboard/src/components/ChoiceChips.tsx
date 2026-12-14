// The one row of tap-to-send buttons: one per option a question offers, each
// sending that option's own words as the owner's answer.
export function ChoiceChips({ options, onPick }: { options: Array<{ label: string; sentence: string }>; onPick: (sentence: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5 mt-1.5">
      {options.map((o) => (
        <button key={o.sentence} type="button" className="dojo3-canvas-chip" onClick={() => onPick(o.sentence)}>
          <span className="dojo3-canvas-chip__label">{o.label}</span>
        </button>
      ))}
    </div>
  );
}
