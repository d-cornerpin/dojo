import { useState } from 'react';
import type { VaultStats as VaultStatsType } from '../lib/api';
import { bulkDiscardArchives } from '../lib/api';
import { formatRelative } from '../lib/dates';
import { useToast } from '../hooks/useToast';
import { Icon, Menu, Question } from './ui';

interface VaultStatsProps {
  stats: VaultStatsType | null;
  onArchivesDiscarded?: () => void;
}

export const VaultStats = ({ stats, onArchivesDiscarded }: VaultStatsProps) => {
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState<{ what: string; filter: { all?: boolean; olderThanDays?: number } } | null>(null);
  const toast = useToast();

  if (!stats) return null;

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
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3 t-desc">
      <StatItem label="Pinned" value={stats.pinnedCount} />
      <StatItem label="Permanent" value={stats.permanentCount} />
      {stats.totalEntries > 0 && <StatItem label="Confidence" value={`${(stats.avgConfidence * 100).toFixed(0)}%`} />}
      <StatItem label="Used today" value={stats.retrievedToday} />
      <span>
        Not yet dreamed <b className="t-value">{stats.unprocessedArchives}</b>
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

      {discarding && (
        <Question ask={`Discard ${discarding.what}? They are deleted for good, and no memories are saved from them. Your chat history is kept. Conversations already read are not affected.`}
          yes="Yes, discard" busy={busy} onYes={() => void discard()} onCancel={() => setDiscarding(null)} />
      )}
    </div>
  );
};

const StatItem = ({ label, value }: { label: string; value: string | number }) => (
  <span>{label} <b className="t-value">{value}</b></span>
);

