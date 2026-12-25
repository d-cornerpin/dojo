import { useState, useEffect, useRef } from 'react';
import { formatDate } from '../lib/dates';
import { request } from '../lib/api';
import { formatFileSize } from './composer-restore';
import { useToast } from '../hooks/useToast';
import { Button, Loading, LoadFailed, Note, Pick, Question } from './ui';

interface VersionData {
  id: string;
  versionNumber: number;
  techniqueMd: string;
  changedBy: string | null;
  changeSummary: string | null;
  createdAt: string;
}

interface UsageData {
  id: string;
  agentId: string;
  agentName: string | null;
  usedAt: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function api(path: string, options?: RequestInit): Promise<any> {
  return request(`/techniques${path}`, options);
}

// Each segment is encoded, so a name with '#', '?' or '&' reaches the server whole.
export const filePathForUrl = (filePath: string) => filePath.split('/').map(encodeURIComponent).join('/');

// ── Files Tab (read-only) ──

export const FilesTab = ({ technique }: { technique: { id: string; files: Array<{ path: string; size: number; isDirectory: boolean }> } }) => {
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  // Only the newest click may draw: an older read that answers last is dropped.
  const latest = useRef(0);

  const loadFile = async (filePath: string) => {
    const mine = ++latest.current;
    setLoadingFile(true);
    setSelectedFile(filePath);
    setFileContent('');
    setFileError(null);
    const data = await api(`/${technique.id}/files/${filePathForUrl(filePath)}`);
    if (mine !== latest.current) return;
    if (data.ok) setFileContent(data.data.content);
    else setFileError(data.error ?? 'The file could not be read.');
    setLoadingFile(false);
  };

  const files = technique.files.filter(f => !f.isDirectory);
  const dirs = technique.files.filter(f => f.isDirectory);
  if (technique.files.length === 0) return <div className="empty"><p>No files yet.</p></div>;

  return (
    <div className="flex flex-wrap items-start gap-4">
      <div className="card p-1.5 w-full sm:w-64 overflow-y-auto max-h-[500px]">
        {dirs.map(d => (
          <div key={d.path} className="t-desc px-2.5 py-1 break-all">{d.path}/</div>
        ))}
        {files.map(f => (
          <Pick key={f.path} on={selectedFile === f.path} onClick={() => loadFile(f.path)}>
            {f.path} <span className="t-desc ml-1">({formatFileSize(f.size)})</span>
          </Pick>
        ))}
        {files.length === 0 && <p className="t-desc px-2.5 py-1">No files yet.</p>}
      </div>

      <div className="card flex-1 min-w-[16rem]">
        {selectedFile ? (
          loadingFile ? (
            <Loading />
          ) : (
            <div>
              <div className="t-desc break-all mb-2">{selectedFile}</div>
              {fileError ? (
                <Note kind="error">Could not read the file: {fileError}</Note>
              ) : (
                <pre className="t-value text-ink-2 whitespace-pre-wrap break-words overflow-auto max-h-[500px]">{fileContent}</pre>
              )}
            </div>
          )
        ) : (
          <p className="t-desc">Pick a file to see it.</p>
        )}
      </div>
    </div>
  );
};

// ── Usage Tab ──

export const UsageTab = ({ techniqueId }: { techniqueId: string }) => {
  const [usage, setUsage] = useState<UsageData[]>([]);
  const [spent, setSpent] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api(`/${techniqueId}/usage`).then(data => {
      if (!active) return;
      if (data.ok) { setUsage(data.data.uses); setSpent(data.data.spentUsd30d); }
      else { setUsage([]); setError(data.error ?? 'unknown error'); }
      setLoading(false);
    });
    return () => { active = false; };
  }, [techniqueId, attempt]);

  if (loading) return <Loading />;
  if (error) return <LoadFailed what="usage" error={error} onRetry={() => setAttempt(n => n + 1)} />;
  if (usage.length === 0) return <div className="empty"><p>No usage recorded yet.</p></div>;

  return (
    <div className="card p-0 overflow-auto">
      <div className="t-desc p-3">Spent in turns that used it, last 30 days: ${spent.toFixed(2)}</div>
      <table className="w-full t-body">
        <thead>
          <tr className="border-b border-hair">
            <th className="text-left p-3">Agent</th>
            <th className="text-left p-3">When</th>
          </tr>
        </thead>
        <tbody>
          {usage.map(u => (
            <tr key={u.id} className="border-b border-hair">
              <td className="p-3 break-words">{u.agentName ?? u.agentId.slice(0, 8)}</td>
              <td className="p-3 text-ink-2">{formatDate(u.usedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

// ── Versions Tab ──

export const VersionsTab = ({ techniqueId, onRestored }: { techniqueId: string; onRestored?: () => void }) => {
  const [versions, setVersions] = useState<VersionData[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedVersion, setSelectedVersion] = useState<VersionData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const toast = useToast();

  const restore = async (n: number) => {
    const data = await api(`/${techniqueId}/versions/${n}/restore`, { method: 'POST' });
    if (data.ok) { setAttempt(a => a + 1); onRestored?.(); }
    else toast.error(data.error ?? 'The version could not be restored.');
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setSelectedVersion(null);
    setConfirmRestore(false);
    api(`/${techniqueId}/versions`).then(data => {
      if (!active) return;
      if (data.ok) setVersions(data.data);
      else { setVersions([]); setError(data.error ?? 'unknown error'); }
      setLoading(false);
    });
    return () => { active = false; };
  }, [techniqueId, attempt]);

  if (loading) return <Loading />;
  if (error) return <LoadFailed what="versions" error={error} onRetry={() => setAttempt(n => n + 1)} />;

  return (
    <div className="flex flex-wrap items-start gap-4">
      <div className="card p-1.5 w-full sm:w-72 space-y-0.5">
        {versions.map(v => (
          <Pick
            key={v.id}
            on={selectedVersion?.id === v.id}
            onClick={() => { setSelectedVersion(v); setConfirmRestore(false); }}
          >
            <div className="t-field">Version {v.versionNumber}</div>
            <div className="t-desc">{v.changeSummary ?? 'No description'}</div>
            <div className="t-desc">
              {v.changedBy ?? 'Dojo'} &middot; {formatDate(v.createdAt)}
            </div>
          </Pick>
        ))}
      </div>

      <div className="card relative flex-1 min-w-[16rem]">
        {selectedVersion ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <span className="t-body">Version {selectedVersion.versionNumber}</span>
              {selectedVersion.id !== versions[0]?.id && (
                <Button small onClick={() => setConfirmRestore(true)}>Restore these instructions</Button>
              )}
            </div>
            {confirmRestore && (
              <Question ask={`Restore these instructions from version ${selectedVersion.versionNumber}? The files are left as they are.`} yes="Yes, restore" safe onYes={() => { setConfirmRestore(false); void restore(selectedVersion.versionNumber); }} onCancel={() => setConfirmRestore(false)} />
            )}
            <pre className="t-value text-ink-2 whitespace-pre-wrap break-words overflow-auto max-h-[500px]">
              {selectedVersion.techniqueMd}
            </pre>
          </>
        ) : (
          <p className="t-desc">Pick a version to see it.</p>
        )}
      </div>
    </div>
  );
};
