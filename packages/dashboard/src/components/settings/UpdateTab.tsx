// ── Settings → The Update tab. `RollbackSection` travels with it: this tab is its only renderer.

import { useState, useEffect, useRef } from 'react';
import * as api from '../../lib/api';
import { DataBackupNotice } from '../DataBackupNotice';
import { DiskSpaceNotice } from '../DiskSpaceNotice';
import { CanvasMarkdown } from '../CanvasMarkdown';
import { formatDateShort } from '../../lib/dates';
import { useRestartWait } from '../../lib/use-restart-wait';
import { Button, Choice, Note } from '../ui';



export const UpdateTab = () => {
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<api.UpdateCheckResult | null>(null);
  const [updateResult, setUpdateResult] = useState<string | null>(null);
  // True when the last apply answer said the install is waiting for a quiet moment.
  const [applyWaits, setApplyWaits] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [channel, setChannel] = useState<api.UpdateChannel>('stable');
  const [switchingChannel, setSwitchingChannel] = useState(false);
  const [dbBackup, setDbBackup] = useState<api.MigrationBackupOutcome | null>(null);
  const restart = useRestartWait();

  // Every path that writes the release info or the channel takes a ticket first and drops its own
  // answer if a newer request started meanwhile, so a slow old answer cannot undo a newer one.
  const latestCheck = useRef(0);

  const checkUpdates = async () => {
    const mine = ++latestCheck.current;
    setChecking(true);
    setError(null);
    const result = await api.checkForUpdates();
    if (mine !== latestCheck.current) { setChecking(false); return; }
    if (result.ok) {
      setUpdateInfo(result.data);
      if (result.data.channel) setChannel(result.data.channel);
      if (result.data.error) setError(result.data.error);
    } else {
      setError(result.error);
    }
    setChecking(false);
  };

  useEffect(() => {
    checkUpdates();
    // Not a new ticket (that would void the first check above); it just yields to any newer request.
    const startedAt = latestCheck.current;
    api.getUpdateChannel().then(r => { if (r.ok && startedAt === latestCheck.current) setChannel(r.data.channel); });
    api.getDbBackupStatus().then(r => { if (r.ok) setDbBackup(r.data.backup); });
  }, []);

  // Switching the channel only changes which release the updater targets; it never
  // auto-downgrades. The returned check refreshes the panel in one trip.
  const switchChannel = async (next: api.UpdateChannel) => {
    if (next === channel || switchingChannel) return;
    const mine = ++latestCheck.current;
    setSwitchingChannel(true);
    setError(null);
    setUpdateResult(null);
    const r = await api.setUpdateChannel(next);
    if (mine !== latestCheck.current) { setSwitchingChannel(false); return; }
    if (r.ok) {
      setChannel(r.data.channel);
      setUpdateInfo(r.data.check);
      if (r.data.check.error) setError(r.data.check.error);
    } else {
      setError(r.error);
    }
    setSwitchingChannel(false);
  };

  const handleUpdate = async () => {
    if (!confirm('Download the latest version and restart the Dojo once no agent is mid-task?')) return;
    setUpdating(true);
    setError(null);
    setUpdateResult(null);
    setApplyWaits(false);
    const result = await api.applyUpdate();
    if (result.ok) {
      setApplyWaits(!!result.data.waiting);
      setUpdateResult(result.data.message);
      const failure = await restart.follow(result.data.newVersion ?? null, result.data.previousVersion ?? updateInfo?.currentVersion ?? null);
      if (failure) { setError(failure); setUpdateResult(null); setApplyWaits(false); setUpdating(false); }
    } else {
      setError(result.error);
      setUpdating(false);
    }
  };

  const handleUpdateNow = async () => {
    const r = await api.updateNow();
    if (!r.ok) setError(r.error);
    else { setApplyWaits(false); if (!r.data.started) setError('Nothing was waiting to install any more.'); }
  };

  return (
    <div className="scards">
      <div className="card space-y-4">
        <div>
          <div className="t-title mb-1.5">Updates</div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="t-body">Update channel</span>
          <Choice label="Update channel" value={channel} onChange={switchChannel} options={[{ v: 'stable', l: 'Stable', off: switchingChannel }, { v: 'preflight', l: 'Preflight', off: switchingChannel }]} />
        </div>

        {channel === 'preflight' && (
          <Note kind="warn" className="mb-3">
            Preflight installs early test builds that may be unstable. Going back to Stable does not
            downgrade you; later updates come from Stable.
          </Note>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="t-body">Current version</span>
          <span className="t-body break-words">{updateInfo?.currentVersion ?? '...'}</span>
        </div>

        {updateInfo?.latestVersion && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="t-body">Latest version</span>
            <span className="t-body break-words">{updateInfo.latestVersion}</span>
          </div>
        )}

        {updateInfo && !updateInfo.updateAvailable && !updateInfo.error && (
          <Note kind="good" className="mb-3">
            You're up to date.
          </Note>
        )}

        {updateInfo?.updateAvailable && (
          <Note kind="warn" className="mb-3">
            Update available: {updateInfo.latestVersion}
            {updateInfo.downloadSize && (
              <span className="t-desc ml-2">
                ({(updateInfo.downloadSize / 1024).toFixed(0)} KB)
              </span>
            )}
          </Note>
        )}

        {/* Notes stay visible after installing: the newest release becomes what is installed. */}
        {updateInfo?.releaseNotes && (updateInfo.updateAvailable || updateInfo.latestVersion === updateInfo.currentVersion) && (
          <div>
            <span className="t-label block mb-1.5">{updateInfo.updateAvailable ? 'Release notes' : `What's new in ${updateInfo.currentVersion}`}</span>
            <div className="mt-1 t-desc break-words max-h-60 overflow-y-auto">
              <CanvasMarkdown content={updateInfo.releaseNotes} />
            </div>
          </div>
        )}

        {error && (
          <Note kind="error" className="mb-3">
            {error}
          </Note>
        )}

        {updateResult && (
          <Note className="mb-3">
            {updateResult}
          </Note>
        )}

        {/* Pre-flight checks for the update about to run, above the record of the last one. */}
        <DiskSpaceNotice disk={updateInfo?.disk} />
        <DataBackupNotice backup={dbBackup} />

        <div className="flex items-center gap-2 flex-wrap">
          <Button small busy={checking} onClick={checkUpdates} disabled={checking || updating}>Check for updates</Button>

          {updateInfo?.updateAvailable && (
            <Button kind="main" small busy={updating} tip={updateInfo?.disk?.ok === false
                ? 'Not enough free disk space, see the warning above'
                : undefined} onClick={handleUpdate} disabled={updating || updateInfo?.disk?.ok === false}>Install update</Button>
          )}

          {applyWaits && (
            <Button small onClick={handleUpdateNow}>
              Update now
            </Button>
          )}
        </div>

        {updating && (
          <div className="t-desc mt-1.5">
            Downloading and installing. The Dojo restarts and this page reloads by itself.
            {restart.status && <div data-testid="restart-status">{restart.status}</div>}
          </div>
        )}
      </div>
      <RollbackSection currentVersion={updateInfo?.currentVersion ?? null} />
    </div>
  );
};

const RollbackSection = ({ currentVersion }: { currentVersion: string | null }) => {
  const [releases, setReleases] = useState<api.ReleaseInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [rollingBack, setRollingBack] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const restart = useRestartWait();

  const loadReleases = async () => {
    setLoading(true);
    const r = await api.listReleases();
    if (r.ok) {
      setReleases(r.data.releases);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadReleases();
  }, []);

  const handleRollback = async (tag: string, version: string) => {
    if (!confirm(`Roll back to ${version}? This downloads it, replaces what is installed and restarts the Dojo.`)) return;
    setRollingBack(tag);
    setError(null);
    setResult(null);
    const r = await api.rollbackToVersion(tag);
    if (r.ok) {
      setResult(r.data.message);
      const failure = await restart.follow(r.data.newVersion ?? version, r.data.previousVersion ?? currentVersion, 'rollback');
      if (failure) { setError(failure); setResult(null); setRollingBack(null); }
    } else {
      setError(r.error ?? 'Could not go back');
      setRollingBack(null);
    }
  };

  return (
    <div className="card space-y-3">
      <div className="t-title mb-1.5">Earlier versions</div>
      <div className="t-desc mb-3.5">Roll back to one if this version has problems.</div>

      {loading && <p className="t-desc mt-1.5">Loading...</p>}

      {result && (
        <Note className="mb-3">
          {result}
          {restart.status && rollingBack && <div data-testid="restart-status">{restart.status}</div>}
        </Note>
      )}
      {error && (
        <Note kind="error" className="mb-3">
          {error}
        </Note>
      )}

      <div className="space-y-1 max-h-[500px] overflow-y-auto">
        {releases.map(r => (
          <div key={r.tag} className={`flex items-center justify-between gap-2 p-2.5 round-s ${r.isCurrent ? '' : 'well'}`}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="t-body break-words">{r.version}</span>
                {r.isCurrent && <span className="badge">current</span>}
              </div>
              <div className="t-desc mt-1.5 break-words">{r.name} · {formatDateShort(r.publishedAt)}</div>
            </div>

            {!r.isCurrent && r.downloadUrl && (
              <Button small busy={rollingBack === r.tag} onClick={() => handleRollback(r.tag, r.version)} disabled={!!rollingBack} className="shrink-0">Roll back</Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
