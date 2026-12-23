import * as api from '../lib/api';
import { Note } from './ui';

// The disk-space pre-flight sits immediately above `DataBackupNotice`, and the order is
// deliberate: this one is about the update being considered now, that one a record of the last.

const gb = (n: number | null | undefined): string =>
  n === null || n === undefined ? '?' : `${(n / 1e9).toFixed(2)} GB`;

export const DiskSpaceNotice = ({ disk }: { disk: api.UpdateDiskNeed | null | undefined }) => {
  // Nothing measured, or nothing to warn about: say nothing.
  if (!disk) return null;

  // Not knowing is not the same as fine: say it, and never block on it.
  if (!disk.measured) {
    return (
      <Note className="mb-3">
        Could not read your free disk space. If it runs short, the update stops safely.
      </Note>
    );
  }

  if (disk.ok) return null;

  return (
    <Note kind="warn" className="mb-3">
      <strong>Not enough free disk space for this update.</strong> It needs about{' '}
      {gb(disk.totalNeedBytes)} free and you have {gb(disk.freeBytes)}, about{' '}
      <strong>{gb(disk.shortfallBytes)} short</strong>.
      <div className="mt-1">Nothing has changed. Free some space, then check for updates again.</div>
    </Note>
  );
};
