import { useState, useEffect, useCallback, useRef } from 'react';
import * as api from '../lib/api';
import type { AgentFileRow } from '../lib/api';
import { useActiveAgent } from '../components/ActiveAgentProvider';
import { useRightDock } from '../components/RightDockProvider';
import { formatFileSize } from '../components/composer-restore';
import { formatDate } from '../lib/dates';
import { PanelHead } from '../components/PanelHead';
import { Button, Note } from '../components/ui';

export function Files() {
  const { agentId, agentName } = useActiveAgent();
  const { open } = useRightDock();
  const [files, setFiles] = useState<AgentFileRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // The load ticket drops an answer that is no longer the latest ask (agent changed, retry).
  const loadTicket = useRef(0);
  const load = useCallback(async () => {
    const mine = ++loadTicket.current;
    setLoading(true); setLoadError(null);
    const result = await api.getAgentFiles(agentId);
    if (mine !== loadTicket.current) return;
    setFiles(result.ok ? result.data.files : []);
    if (!result.ok) setLoadError(result.error || 'unknown error');
    setLoading(false);
  }, [agentId]);

  useEffect(() => { void load(); }, [load]);

  return (
    <>
      <PanelHead title="Files" meta={agentName} />

      {loading ? (
        <p className="t-desc mt-1.5">Loading...</p>
      ) : loadError !== null && files.length === 0 ? (
        <Note kind="error" className="mb-3">
          Could not load files: {loadError}{' '}<Button small onClick={() => void load()}>Retry</Button>
        </Note>
      ) : files.length === 0 ? (
        <p className="t-desc mt-1.5">
          Nothing yet. Files {agentName} makes or shows you appear here.
        </p>
      ) : (
        <div className="card anim">
          {files.map((f) => (
            <div key={f.id} className="py-2 border-t border-hair first:border-t-0">
              <div className="t-field break-all">{f.filename}</div>
              <div className="text-ink-4 t-desc">
                {formatFileSize(f.size)} · {formatDate(f.createdAt)}
                {' · '}<button type="button" className="link" onClick={() =>
                  open({ kind: 'canvas', title: f.filename, url: `/api/upload/download/${f.id}?inline=1`, path: f.path })
                }>Open</button>
                {' · '}<a className="link" href={`/api/upload/download/${f.id}`} download>Download</a>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
