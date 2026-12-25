import { useState, useEffect } from 'react';
import type { PostMigrationCheck } from '@dojo/shared';
import { useWebSocket } from '../hooks/useWebSocket';
import { request } from '../lib/api';
import { ImportWizard } from './ImportWizard';
import { Button } from './ui';

// After an import, the guided "Set up" step lives in the ImportWizard. This
// banner is just the resumability hook: if there are still items that need the
// user, it offers to reopen the wizard at that step. No more flat check dump.
export const PostMigrationBanner = () => {
  const [checks, setChecks] = useState<PostMigrationCheck[]>([]);
  const [dismissed, setDismissed] = useState(true);
  const [loading, setLoading] = useState(true);
  const [resume, setResume] = useState(false);
  const { subscribe } = useWebSocket();

  useEffect(() => {
    (async () => {
      const result = await request<{ checks?: PostMigrationCheck[]; dismissed: boolean }>(
        '/migration/import/status',
      );
      if (result.ok) {
        setChecks(result.data.checks || []);
        setDismissed(result.data.dismissed);
      }
      setLoading(false);
    })();
  }, []);

  useEffect(() => {
    const unsub = subscribe('migration:checks', (e) => {
      if (e.type !== 'migration:checks') return;
      setChecks(e.data.checks);
      setDismissed(e.data.dismissed);
    });
    return unsub;
  }, [subscribe]);

  const handleDismiss = async () => {
    await request('/migration/import/dismiss', { method: 'POST' });
    setDismissed(true);
  };

  // Everything not ok still needs the user, missing local models included.
  const remaining = checks.filter((c) => c.status !== 'ok').length;

  if (loading) return null;

  // The open wizard stays when the last item resolves; only the offer to resume goes.
  return (
    <>
      {!dismissed && remaining > 0 && <div className="card mx-6 mt-4 px-4 py-3 flex flex-wrap items-center gap-3">
        <p className="t-body text-ink flex-1 min-w-[220px]">
          Finish setting up your imported Dojo: <strong>{remaining}</strong> item{remaining === 1 ? ' needs' : 's need'} you.
        </p>
        <Button kind="main" small onClick={() => setResume(true)} className="shrink-0">Resume setup</Button>
        <Button kind="word" small onClick={handleDismiss}>Dismiss</Button>
      </div>}

      {resume && (
        <ImportWizard
          asModal
          initialStep="setup"
          onClose={() => setResume(false)}
          onComplete={() => { setResume(false); void handleDismiss(); }}
        />
      )}
    </>
  );
};
