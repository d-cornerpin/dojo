/** Under an owner's bubble: the offer to take a waiting send back, then the mark that says it
 *  was taken back. Nothing is ever deleted, so "taken back" is a mark on the bubble. */
export const TakeBackPill = ({ waiting, calledOff, onTakeBack }: {
  waiting: boolean; calledOff: boolean; onTakeBack: () => void;
}) => {
  if (calledOff) {
    return (
      <div className="mt-1 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-ui/[0.05] text-tertiary text-[10px] font-mono">
        <span>Called off</span>
      </div>
    );
  }
  if (!waiting) return null;
  return (
    <button
      type="button"
      onClick={onTakeBack}
      className="mt-1 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-ui/[0.05] text-tertiary text-[10px] font-mono"
    >
      <span>Waiting · Take back</span>
    </button>
  );
};