import * as api from '../lib/api';
import { formatDate } from '../lib/dates';
import { Note } from './ui';

// Reverting a version does not undo a data change, only the snapshot taken just before does:
// show where it was written, or what it costs that there is none.
export const DataBackupNotice = ({ backup }: { backup: api.MigrationBackupOutcome | null }) => {
  // Nothing to say: this box has never run an update that changed the database.
  if (!backup || backup.status === 'not-applicable') return null;

  const mb = (n?: number) => (n === undefined ? '?' : `${(n / 1e6).toFixed(0)} MB`);
  const when = formatDate(backup.at);

  if (backup.status === 'written') {
    return (
      <Note kind="good" className="mb-3">
        Your data was backed up before the last update ({when}).
        <div className="mt-1 t-value break-all">{backup.path}</div>
        <div className="mt-1">
          {mb(backup.bytes)}. To undo, stop the Dojo and run{' '}
          <span className="t-value break-all">~/.dojo/scripts/restore-db.sh</span>.
        </div>
      </Note>
    );
  }

  const why = backup.status === 'skipped-low-disk'
    ? `there was not enough free disk space (it needed ${mb(backup.neededBytes)} free and had ${mb(backup.freeBytes)})`
    : `the backup could not be written (${backup.error ?? 'unknown error'})`;

  return (
    <Note kind="warn" className="mb-3">
      The last update changed your data and <strong>no backup was made first</strong> ({when})
      {backup.overridden ? ', because the backup check was skipped' : ''}: {why}.
      <div className="mt-1">
        There is no copy of your old data, so the previous version cannot get it back.
      </div>
    </Note>
  );
};

