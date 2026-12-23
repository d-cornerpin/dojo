import { useState, useEffect } from 'react';
import type { PostMigrationCheck } from '@dojo/shared';
import { useWebSocket } from '../hooks/useWebSocket';
import { request } from '../lib/api';
import { ImportWizard } from './ImportWizard';

// Kept here (and imported by ImportWizard as a type) so the manifest shape lives
// in one place on the dashboard side.
export interface ExportManifest {
  version: string;
  platform_version: string;
  exported_at: string;
  exported_from: {
    hostname: string;
    username: string;
    home_directory: string;
    os_version: string;
    node_version: string;
  };
  contents: {
    database: boolean;
    database_size_bytes: number;
    prompts: string[];
    techniques_count: number;
    techniques: string[];
    vault_entries_count: number;
    agents_count: number;
    agents: Array<{ name: string; classification: string; model: string | null }>;
    google_workspace_connected: boolean;
    google_workspace_email: string | null;
    microsoft_connected: boolean;
    ollama_models: string[];
    providers: string[];
    uploads_size_bytes: number;
    cloudflare_named_tunnel?: boolean;
  };
  encryption: string;
  checksum: string;
}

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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const unsub = subscribe('migration:checks', (e: any) => {
      if (e.data?.checks) setChecks(e.data.checks);
      if (typeof e.data?.dismissed === 'boolean') setDismissed(e.data.dismissed);
    });
    return unsub;
  }, [subscribe]);

  const handleDismiss = async () => {
    await request('/migration/import/dismiss', { method: 'POST' });
    setDismissed(true);
  };

  // Items that still need the user: action items + technique setup cards.
  const remaining = checks.filter(
    (c) => c.status === 'action_needed' && (c.category === 'action' || c.category === 'technique'),
  ).length;

  if (loading || dismissed || remaining === 0) return null;

  return (
    <>
      <div className="glass-card mx-6 mt-4 px-4 py-3 flex flex-wrap items-center gap-3">
        <p className="text-sm text-ink flex-1 min-w-0">
          Finish setting up your imported Dojo: <strong className="text-ink">{remaining}</strong> item{remaining === 1 ? ' needs' : 's need'} you.
        </p>
        <button onClick={() => setResume(true)} className="glass-btn glass-btn-primary text-xs shrink-0">Resume setup</button>
        <button onClick={handleDismiss} className="text-ink-2 hover:text-ink text-xs shrink-0">Dismiss</button>
      </div>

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
