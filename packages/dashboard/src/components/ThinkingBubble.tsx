import { Dots } from './ui';

export const ThinkingBubble = ({ step }: { step?: string | null }) => (
  <div className="flex justify-start">
    <div className="bubble-assistant px-5 py-3.5">
      <div className="flex items-center">
        <div className="thinking-dots text-accent" role="status" aria-label="Working"><Dots /></div>
        {step && <span className="t-desc ml-3">{step}</span>}
      </div>
    </div>
  </div>
);
