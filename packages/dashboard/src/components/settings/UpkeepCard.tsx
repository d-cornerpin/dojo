// Settings, Dojo: the tour, moving to another Mac, restarting, and the versions kept from before each update.

import { useEffect, useState } from 'react';
import * as api from '../../lib/api';
import { useWebSocket } from '../../hooks/useWebSocket';
import { useGuardedLoad } from '../../lib/load-guard';
import { useToast } from '../../hooks/useToast';
import { DojoTutorial } from '../DojoTutorial';
import { ImportWizard } from '../ImportWizard';
import { MigrationExport } from '../MigrationExport';
import { Button, LoadFailed, Note, Question, Row, useFold } from '../ui';

export const UpkeepCard = () => (
  <div className="card py-1">
    <TourRow />
    <MoveRow />
    <ServerRow />
    <BackupsRow />
  </div>
);

export const TourRow = () => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Row name="Tour" control={<Button small tip="How the Dojo works" onClick={() => setOpen(true)}>Start</Button>} />
      {open && <DojoTutorial onClose={() => setOpen(false)} />}
    </>
  );
};

const MoveRow = () => {
  const [importing, setImporting] = useState(false);
  return (
    <>
      <Row name="Move to another Mac" control={<>
        <MigrationExport />
        <Button small onClick={() => setImporting(true)}>Import</Button>
      </>} />
      {importing && <ImportWizard asModal onClose={() => setImporting(false)} onComplete={() => window.location.reload()} />}
    </>
  );
};

// Under launchd the server restarts itself; a hand-started dev server does not, so the question says so.
const ServerRow = () => {
  const [step, setStep] = useState<'rest' | 'asking' | 'restarting'>('rest');
  const toast = useToast();
  const { reconnectCount } = useWebSocket();
  // The server is back once the socket reconnects.
  useEffect(() => { setStep((s) => (s === 'restarting' ? 'rest' : s)); }, [reconnectCount]);

  const restart = async () => {
    setStep('restarting');
    const result = await api.restartServer();
    if (!result.ok) {
      toast.error(`Restart failed: ${result.error}`);
      setStep('rest');
      return;
    }
    toast.info((result.data?.mode ?? 'production') === 'production'
      ? 'Restarting. Back in a few seconds.'
      : 'The Dojo stopped. Start it again yourself (npm run dev).');
  };

  return (
    <Row name="Restart the Dojo" control={<Button small disabled={step !== 'rest'} onClick={() => setStep('asking')}>Restart</Button>}>
      {step === 'asking' ? (
        <Question safe yes="Restart now" onYes={restart} onCancel={() => setStep('rest')} ask={<>
          The Dojo stops now and is back in a few seconds. If you started it with <code>npm run dev</code>, you must
          start it again yourself.
        </>} />
      ) : step === 'restarting' && <Note kind="warn">Restarting. This page reconnects by itself.</Note>}
    </Row>
  );
};

const POLL_MS = 5000;
const PATIENCE_MS = 10 * 60 * 1000;

const BackupsRow = () => {
  const load = useGuardedLoad('platform-backups', () => api.listPlatformBackups());
  const [cleaning, setCleaning] = useState(false);
  const toast = useToast();
  const failed = load.status === 'failed';
  const { fold } = useFold(failed);
  const keep = load.data?.keepDefault ?? 2;   // the server's number; the words and the request share it

  /** Asks the server to clean up, then waits for it to finish and says how it went. */
  const cleanUp = async () => {
    const result = await api.cleanupPlatformBackups(keep);
    if (!result.ok) return toast.error(`Cleanup failed to start: ${result.error}`);
    if (result.data?.status === 'noop') return toast.info(result.data.message);
    toast.info(`Cleaning up ${result.data?.targetCount ?? '?'} backup(s). This can take a few minutes.`);

    for (const start = Date.now(); Date.now() - start < PATIENCE_MS;) {
      await new Promise((r) => { setTimeout(r, POLL_MS); });
      const status = await api.getCleanupStatus();
      if (!status.ok || !status.data || status.data.inProgress) continue;   // a missed answer is asked for again
      const s = status.data;
      if (s.error) toast.error(`Cleanup failed: ${s.error}`);
      else if (s.failedCount > 0) toast.warning(`Cleanup partially complete: ${s.deletedCount} deleted, ${s.failedCount} failed. ${s.remainingOnDisk} backups still on disk.`);
      else toast.info(`Cleaned up ${s.deletedCount} backup(s). ${s.remainingOnDisk} kept.`);
      return load.refresh();
    }
    return toast.warning('Cleanup is still running. Check back later.');
  };

  return (
    <Row name="Old backups" {...fold} control={load.data && <>
      <span className="t-desc">{load.data.count === 0 ? 'None' : `${load.data.count} kept`}</span>
      {load.data.count > keep && (
        <Button small busy={cleaning} tip={`Keeps the newest ${keep}`} onClick={() => { setCleaning(true); void cleanUp().finally(() => setCleaning(false)); }}>Clean up</Button>
      )}
    </>}>
      {failed
        ? <LoadFailed what="the old backups" error={load.error} onRetry={load.reload} />
        : <p className="t-desc">Each update keeps a copy of the version before it. The newest {keep} are worth keeping.</p>}
    </Row>
  );
};
