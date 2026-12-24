import { Button } from './ui';

// The one row of tap-to-send buttons: one per option a question offers, each
// sending that option's own words as the owner's answer.
export function ChoiceChips({ options, onPick }: { options: Array<{ label: string; sentence: string }>; onPick: (sentence: string) => void }) {
  return (
    <div className="choices flex flex-wrap gap-1.5 mt-1.5">
      {options.map((o) => (
        <Button key={o.sentence} small onClick={() => onPick(o.sentence)}>{o.label}</Button>
      ))}
    </div>
  );
}
