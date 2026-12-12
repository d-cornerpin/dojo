export const ThinkingBubble = ({ step }: { step?: string | null }) => (
  <div className="flex justify-start">
    <div className="bubble-assistant px-5 py-3.5">
      <div className="flex items-center">
        <div className="thinking-dots">
          <div className="thinking-dot" />
          <div className="thinking-dot" />
          <div className="thinking-dot" />
        </div>
        {step && <span className="text-secondary text-[11px] font-sans ml-3">{step}</span>}
      </div>
    </div>
  </div>
);
