import { ChoiceChips } from './ChoiceChips';
import { STARTER_ROUTINES, starterSentence } from './StarterRoutines';

/** The shipped purposes, as the owner's own words to his main agent: one tap, and
 *  the main agent's turn is what makes the helper, the schedule and the procedure. */
export function PurposePicks({ onPick }: { onPick: (sentence: string) => void }) {
  return (
    <>
      <p className="text-sm text-secondary mt-3">Or start with one of these:</p>
      <ChoiceChips
        options={STARTER_ROUTINES.map((s) => ({ label: s.label, sentence: s.sentence ?? starterSentence(s) }))}
        onPick={onPick}
      />
    </>
  );
}