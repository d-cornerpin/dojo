// ── Settings → The Update tab. `RollbackSection` travels with it: this tab is its only renderer.

import { useState, useEffect, useRef } from 'react';
import * as api from '../../lib/api';
import { DataBackupNotice } from '../DataBackupNotice';
import { DiskSpaceNotice } from '../DiskSpaceNotice';
import { CanvasMarkdown } from '../CanvasMarkdown';
import { formatDateShort } from '../../lib/dates';
import { useRestartWait } from '../../lib/use-restart-wait';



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
      <div className="tile space-y-4">
        <div>
          <div className="scard__title">Updates</div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm">Update channel</span>
          <div className="flex gap-1">
            <button
              type="button"
              disabled={switchingChannel}
              onClick={() => switchChannel('stable')}
              className={`btn btn--sm ${channel === 'stable' ? 'btn--primary' : ''}`}
            >
              Stable
            </button>
            <button
              type="button"
              disabled={switchingChannel}
              onClick={() => switchChannel('preflight')}
              className={`btn btn--sm ${channel === 'preflight' ? 'btn--primary' : ''}`}
            >
              Preflight
            </button>
          </div>
        </div>

        {channel === 'preflight' && (
          <div className="note--warn">
            Preflight installs early test builds that may be unstable. Going back to Stable does not
            downgrade you; later updates come from Stable.
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm">Current version</span>
          <span className="text-sm font-mono break-all">{updateInfo?.currentVersion ?? '...'}</span>
        </div>

        {updateInfo?.latestVersion && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm">Latest version</span>
            <span className="text-sm font-mono break-all">{updateInfo.latestVersion}</span>
          </div>
        )}

        {updateInfo && !updateInfo.updateAvailable && !updateInfo.error && (
          <div className="note--ok">
            You're up to date.
          </div>
        )}

        {updateInfo?.updateAvailable && (
          <div className="note--warn">
            Update available: {updateInfo.latestVersion}
            {updateInfo.downloadSize && (
              <span className="fhelp ml-2">
                ({(updateInfo.downloadSize / 1024).toFixed(0)} KB)
              </span>
            )}
          </div>
        )}

        {/* Notes stay visible after installing: the newest release becomes what is installed. */}
        {updateInfo?.releaseNotes && (updateInfo.updateAvailable || updateInfo.latestVersion === updateInfo.currentVersion) && (
          <div>
            <span className="flabel">{updateInfo.updateAvailable ? 'Release notes' : `What's new in ${updateInfo.currentVersion}`}</span>
            <div className="mt-1 text-xs break-words max-h-60 overflow-y-auto">
              <CanvasMarkdown content={updateInfo.releaseNotes} />
            </div>
          </div>
        )}

        {error && (
          <div className="note--bad">
            {error}
          </div>
        )}

        {updateResult && (
          <div className="note--info">
            {updateResult}
          </div>
        )}

        {/* Pre-flight checks for the update about to run, above the record of the last one. */}
        <DiskSpaceNotice disk={updateInfo?.disk} />
        <DataBackupNotice backup={dbBackup} />

        <div className="srow flex-wrap">
          <button
            type="button"
            onClick={checkUpdates}
            disabled={checking || updating}
            className="btn btn--sm"
          >
            {checking ? 'Checking...' : 'Check for updates'}
          </button>

          {updateInfo?.updateAvailable && (
            <button
              type="button"
              onClick={handleUpdate}
              /* Never invite a click the platform is about to refuse with a 507. `measured === false`
                 deliberately does not disable it: a disk we cannot read is not a disk we know is full. */
              disabled={updating || updateInfo?.disk?.ok === false}
              className="btn btn--primary btn--sm"
              title={updateInfo?.disk?.ok === false
                ? 'Not enough free disk space, see the warning above'
                : undefined}
            >
              {updating ? 'Updating...' : 'Install update'}
            </button>
          )}

          {applyWaits && (
            <button
              type="button"
              onClick={handleUpdateNow}
              className="btn btn--sm"
            >
              Update now
            </button>
          )}
        </div>

        {updating && (
          <div className="fhelp">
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
    <div className="tile space-y-3">
      <div className="scard__title">Earlier versions</div>
      <div className="scard__desc">Roll back to one if this version has problems.</div>

      {loading && <p className="fhelp">Loading...</p>}

      {result && (
        <div className="note--info">
          {result}
          {restart.status && rollingBack && <div data-testid="restart-status">{restart.status}</div>}
        </div>
      )}
      {error && (
        <div className="note--bad">
          {error}
        </div>
      )}

      <div className="space-y-1 max-h-[500px] overflow-y-auto">
        {releases.map(r => (
          <div key={r.tag} className={`flex items-center justify-between gap-2 p-2.5 rounded-lg ${r.isCurrent ? '' : 'glass-nested'}`}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-mono break-all">{r.version}</span>
                {r.isCurrent && <span className="pill pill--norm">current</span>}
              </div>
              <div className="fhelp break-words">{r.name} · {formatDateShort(r.publishedAt)}</div>
            </div>

            {!r.isCurrent && r.downloadUrl && (
              <button type="button" onClick={() => handleRollback(r.tag, r.version)} disabled={!!rollingBack} className="btn btn--sm shrink-0">
                {rollingBack === r.tag ? 'Rolling back...' : 'Roll back'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
