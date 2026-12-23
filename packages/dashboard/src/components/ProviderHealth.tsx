// One card for each provider: is it answering, when it last did, and how often it failed.

import { formatTimestamp } from '../lib/dates';

interface ProviderStatus {
  id: string;
  name: string;
  healthy: boolean;
  lastSuccess: string | null;
  errorCount: number;
}

interface ProviderHealthProps {
  providers: ProviderStatus[];
}

const getStatusInfo = (provider: ProviderStatus): { label: string; down: boolean } => {
  if (provider.healthy && provider.errorCount === 0) return { label: 'Healthy', down: false };
  if (provider.healthy && provider.errorCount > 0) return { label: 'Degraded', down: false };
  return { label: 'Down', down: true };
};

export const ProviderHealth = ({ providers }: ProviderHealthProps) => {
  if (providers.length === 0) {
    return <div className="empty"><p>No providers configured.</p></div>;
  }

  return (
    <div className="cards" style={{ marginTop: 14 }}>
      {providers.map((provider, i) => {
        const status = getStatusInfo(provider);
        return (
          <article
            key={provider.id}
            className={`card ${status.down ? '' : ''} anim`}
            style={{ ['--ci' as string]: `${120 + i * 30}ms` }}
          >
            <div className="tech__head">
              <div className="t-title" style={{ whiteSpace: 'normal' }}>{provider.name}</div>
              <span className={`badge ${status.down ? 'badge--error' : 'badge--good'}`}>
                {status.label}
              </span>
            </div>
            <div className="rows">
              <div>
                <span className="k">Last success</span>
                <span className="v">{formatTimestamp(provider.lastSuccess)}</span>
              </div>
              <div>
                <span className="k">Errors</span>
                <span className="v">{provider.errorCount}</span>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
};
