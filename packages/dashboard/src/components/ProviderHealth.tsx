// One row for each provider: is it answering, when it last did, and how often it failed.

import { formatTimestamp } from '../lib/dates';
import { Row } from './ui';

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

// Successes are remembered only since the server started, so none yet does not mean never.
const lastSuccess = (provider: ProviderStatus): string => {
  if (provider.lastSuccess) return `Last success ${formatTimestamp(provider.lastSuccess)}`;
  return `No ${provider.errorCount > 0 ? 'success' : 'calls'} since the last restart`;
};

export const ProviderHealth = ({ providers }: ProviderHealthProps) => {
  if (providers.length === 0) {
    return <div className="empty">No providers configured.</div>;
  }

  return (
    <div className="card card--rows anim">
      {providers.map((provider) => {
        const status = getStatusInfo(provider);
        const errors = provider.errorCount > 0 ? ` · ${provider.errorCount} error${provider.errorCount === 1 ? '' : 's'}` : '';
        return (
          <Row
            key={provider.id}
            name={provider.name}
            help={`${lastSuccess(provider)}${errors}`}
            control={<span className={`badge ${status.down ? 'badge--error' : status.label === 'Degraded' ? 'badge--warn' : 'badge--good'}`}>{status.label}</span>}
          />
        );
      })}
    </div>
  );
};
