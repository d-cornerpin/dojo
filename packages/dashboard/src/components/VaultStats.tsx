import { useState } from 'react';
import type { VaultStats as VaultStatsType } from '../lib/api';
import { bulkDiscardArchives } from '../lib/api';
import { formatRelative } from '../lib/dates';
import { useToast } from '../hooks/useToast';
import { Icon, Loading, Menu, Question } from './ui';

interface VaultStatsProps {
  stats: VaultStatsType | null;
  loading?: boolean;
  onArchivesDiscarded?: () => void;
}

export const VaultStats = ({ stats, loading, onArchivesDiscarded }: VaultStatsProps) => {
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState<{ what: string; filter: { all?: boolean; olderThanDays?: number } } | null>(null);
  const toast = useToast();

  if (loading || !stats) return <Loading />;

  const typeEntries = Object.entries(stats.byType).sort((a, b) => b[1] - a[1]);

  const discard = async () => {
    if (!discarding) return;
    setBusy(true);
    const res = await bulkDiscardArchives(discarding.filter);
    setBusy(false);
    setDiscarding(null);
    if (res.ok) {
      toast.success(`Discarded ${res.data.deleted} conversation(s)`);
      onArchivesDiscarded?.();
    } else {
      toast.error(res.error ?? 'Discard failed');
    }
  };

  return (
    <div className="vstats anim" style={{ '--ci': '0ms' } as React.CSSProperties}>
      <StatItem label="Total" value={stats.totalEntries} />
      <StatItem label="Pinned" value={stats.pinnedCount} />
      <StatItem label="Permanent" value={stats.permanentCount} />
      <StatItem label="Confidence" value={`${(stats.avgConfidence * 100).toFixed(0)}%`} />
      <StatItem label="Used today" value={stats.retrievedToday} />
      <span>
        Not yet dreamed <b>{stats.unprocessedArchives}</b>
        {stats.unprocessedArchives > 0 && (
          <Menu label="Discard conversations the Dreamer has not read" kind="word" small disabled={busy} items={[
            ...[30, 7, 1].map((days) => {
              const age = `Older than ${days === 1 ? '1 day' : `${days} days`}`;
              return { label: age, onPick: () => setDiscarding({ what: `conversations ${age.toLowerCase()}`, filter: { olderThanDays: days } }) };
            }),
            { label: 'Discard all', danger: true, onPick: () => setDiscarding({ what: 'all unread conversations', filter: { all: true } }) },
          ]}>Discard <Icon name="down" small /></Menu>
        )}
      </span>
      {stats.lastDreamAt && (
        <StatItem label="Last dream" value={formatRelative(stats.lastDreamAt)} />
      )}
      <span>·</span>
      {typeEntries.map(([type, count]) => (
        <span key={type}><b>{count}</b> {type}s</span>
      ))}

      {discarding && (
        <Question ask={`Discard ${discarding.what}? They are deleted for good, and no memories are saved from them. Conversations already read are not affected.`}
          yes="Yes, discard" busy={busy} onYes={() => void discard()} onCancel={() => setDiscarding(null)} />
      )}
    </div>
  );
};

const StatItem = ({ label, value }: { label: string; value: string | number }) => (
  <span>{label} <b>{value}</b></span>
);

