// The tile an account card shows when its status could not load: the reason, then Retry.
export const LoadFailedTile = ({ title, message, error, onRetry }: { title: string; message: string; error: string; onRetry: () => void }) => (
  <div className="tile">
    <h3 className="scard__title">{title}</h3>
    <div className="mt-2 space-y-2">
      <p className="text-xs text-ui/55">{message}: {error}</p>
      <button className="btn btn--sm" onClick={onRetry}>Retry</button>
    </div>
  </div>
);
