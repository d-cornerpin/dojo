import { useState, useEffect, useCallback, useRef } from 'react';
import * as api from '../lib/api';
import type { AgentFileRow } from '../lib/api';
import { useActiveAgent } from '../components/ActiveAgentProvider';
import { useRightDock } from '../components/RightDockProvider';
import { formatFileSize } from '../components/composer-restore';
import { formatDate } from '../lib/dates';
import { PanelHead } from '../components/PanelHead';
import { Button, Icon, LoadFailed, Loading, Row } from '../components/ui';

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
    <div className="files">
      <PanelHead title="Files" meta={agentName} />

      {loading ? (
        <Loading />
      ) : loadError !== null && files.length === 0 ? (
        <LoadFailed what="files" error={loadError} onRetry={() => void load()} />
      ) : files.length === 0 ? (
        <div className="empty">Nothing yet. Files {agentName} makes or shows you appear here.</div>
      ) : (
        <div className="card card--rows anim">
          {files.map((f) => (
            <Row
              key={f.id}
              name={f.filename}
              help={`${formatFileSize(f.size)} · ${formatDate(f.createdAt)}`}
              control={
                <span className="flex items-center gap-1">
                  <Button kind="word" small aria-label={`Open ${f.filename}`} onClick={() =>
                    open({ kind: 'canvas', title: f.filename, url: `/api/upload/download/${f.id}?inline=1`, path: f.path })
                  }>Open</Button>
                  <a className="btn btn--icon btn--s" href={`/api/upload/download/${f.id}`} download aria-label={`Download ${f.filename}`} data-tip="Download">
                    <Icon name="download" />
                  </a>
                </span>
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
