import type { UnattendedTurn } from '@dojo/shared';
import * as api from '../lib/api';
import { useGuardedLoad } from '../lib/load-guard';
import { formatDate } from '../lib/dates';
import { toolFriendlyLabel } from '../lib/tool-display';

// What an agent did in the last 7 days that the owner did not start at the dashboard. The server
// is the one home of that question; this only shows it. Facts, no message text, no arguments.
export const UnattendedWork = () => {
  const load = useGuardedLoad<{ turns: UnattendedTurn[] }>('unattended-work', () => api.getUnattendedWork());
  const turns: UnattendedTurn[] | null = load.status === 'ready' ? load.data?.turns ?? [] : null;

  return (
    <section className="group">
      <div className="group__head">
        <div><div className="group__title">While you were away (last 7 days)</div></div>
      </div>
      {load.status === 'failed' || (turns !== null && turns.length === 0) ? (
        <div className="tile" style={{ marginTop: 14, padding: '32px 16px', textAlign: 'center' }}>
          <span className="phead__meta">
            {load.status === 'failed' ? 'Could not load what ran while you were away.' : 'Nothing ran without you in this time.'}
          </span>
        </div>
      ) : turns !== null ? (
        <div className="tile" style={{ marginTop: 14, padding: 0, overflow: 'hidden' }}>
          <div style={{ maxHeight: 520, overflowY: 'auto' }}>
            {turns.map((turn, i) => (
              <div key={`${turn.agentId}-${turn.turnNumber}-${i}`} style={{ borderTop: '1px solid rgba(140,116,84,.14)' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '150px 130px 1fr 1fr auto', gap: 12, alignItems: 'baseline', padding: '8px 16px' }}>
                  <span className="v" style={{ maxWidth: 'none' }}>{formatDate(turn.startedAt)}</span>
                  <span className="v" style={{ maxWidth: 'none' }}>{turn.agentName}</span>
                  <span className="k" style={{ color: 'var(--dojo3-ink-2)' }}>Started by: {turn.origin}</span>
                  {/* Always a cell, so the ended word stays the last column whether tools ran or not. */}
                  <span className="k" style={{ color: 'var(--dojo3-ink-2)' }}>{turn.tools.length > 0 ? `Did: ${turn.tools.map(toolFriendlyLabel).join(', ')}` : ''}</span>
                  <span className="k" style={{ color: 'var(--dojo3-ink-2)' }}>{turn.ended}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
};
