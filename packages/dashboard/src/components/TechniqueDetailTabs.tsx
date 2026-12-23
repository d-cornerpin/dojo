import { useState, useEffect, useRef } from 'react';
import { formatDate } from '../lib/dates';
import { request } from '../lib/api';
import { formatFileSize } from './composer-restore';
import { useToast } from '../hooks/useToast';
import { Button, Note, Question } from './ui';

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
  notes: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function api(path: string, options?: RequestInit): Promise<any> {
  return request(`/techniques${path}`, options);
}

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
    const data = await api(`/${technique.id}/files/${filePath}`);
    if (mine !== latest.current) return;
    if (data.ok) setFileContent(data.data.content);
    else setFileError(data.error ?? 'The file could not be read.');
    setLoadingFile(false);
  };

  const files = technique.files.filter(f => !f.isDirectory);
  const dirs = technique.files.filter(f => f.isDirectory);

  return (
    <div className="flex flex-wrap items-start gap-4">
      <div className="card w-full sm:w-64 overflow-y-auto max-h-[500px]" style={{ padding: 10 }}>
        {dirs.map(d => (
          <div key={d.path} className="t-desc mt-1.5 break-all">{d.path}/</div>
        ))}
        {files.map(f => (
          <button
            key={f.path}
            type="button"
            onClick={() => loadFile(f.path)}
            className={`w-full text-left t-desc py-1.5 px-2 round-s break-all transition-colors ${
              selectedFile === f.path ? 'bg-tint-2 text-ink' : 'text-ink-2 hover:bg-tint'
            }`}
          >
            {f.path} <span className="text-ink-4 ml-1">({formatFileSize(f.size)})</span>
          </button>
        ))}
        {files.length === 0 && <p className="t-desc mt-1.5">No files yet.</p>}
      </div>

      <div className="card flex-1 min-w-[16rem]">
        {selectedFile ? (
          loadingFile ? (
            <p className="t-desc mt-1.5">Loading...</p>
          ) : (
            <div>
              <div className="t-desc mt-1.5 break-all mb-2">{selectedFile}</div>
              {fileError ? (
                <Note kind="error" className="mb-3">Could not read the file: {fileError}</Note>
              ) : (
                <pre className="t-value text-ink-2 whitespace-pre-wrap break-words overflow-auto max-h-[500px]">{fileContent}</pre>
              )}
            </div>
          )
        ) : (
          <p className="t-desc mt-1.5">Pick a file to see it.</p>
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

  if (loading) return <p className="t-desc mt-1.5">Loading...</p>;
  if (error) {
    return (
      <Note kind="error" className="mb-3">
        Could not load usage: {error}{' '}
        <Button small onClick={() => setAttempt(n => n + 1)}>Retry</Button>
      </Note>
    );
  }
  if (usage.length === 0) {
    return <div className="card"><div className="t-desc mb-3.5" style={{ marginBottom: 0 }}>No usage recorded yet.</div></div>;
  }

  return (
    <div className="card overflow-auto" style={{ padding: 0 }}>
      <div className="t-desc mb-3.5 p-3" style={{ marginBottom: 0 }}>Spent in turns that used it, last 30 days: ${spent.toFixed(2)}</div>
      <table className="w-full t-body">
        <thead>
          <tr className="t-desc text-ink-4 border-b border-hair">
            <th className="text-left p-3">Agent</th>
            <th className="text-left p-3">When</th>
            <th className="text-left p-3">Notes</th>
          </tr>
        </thead>
        <tbody>
          {usage.map(u => (
            <tr key={u.id} className="border-b border-hair">
              <td className="p-3 break-words">{u.agentName ?? u.agentId.slice(0, 8)}</td>
              <td className="p-3 text-ink-2">{formatDate(u.usedAt)}</td>
              <td className="p-3 text-ink-2 break-words">{u.notes ?? '-'}</td>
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

  if (loading) return <p className="t-desc mt-1.5">Loading...</p>;
  if (error) {
    return (
      <Note kind="error" className="mb-3">
        Could not load versions: {error}{' '}
        <Button small onClick={() => setAttempt(n => n + 1)}>Retry</Button>
      </Note>
    );
  }

  return (
    <div className="flex flex-wrap items-start gap-4">
      <div className="w-full sm:w-72 space-y-1.5">
        {versions.map(v => (
          <button
            key={v.id}
            type="button"
            onClick={() => { setSelectedVersion(v); setConfirmRestore(false); }}
            className={`card w-full text-left break-words transition-colors ${
              selectedVersion?.id === v.id ? 'ring-1 ring-warn-line' : 'hover:bg-tint'
            }`}
            style={{ padding: 12 }}
          >
            <div className="t-body">Version {v.versionNumber}</div>
            <div className="t-desc mt-1.5">{v.changeSummary ?? 'No description'}</div>
            <div className="t-desc text-ink-4 mt-0.5">
              {v.changedBy ?? 'Dojo'} &middot; {formatDate(v.createdAt)}
            </div>
          </button>
        ))}
      </div>

      <div className="card relative flex-1 min-w-[16rem]">
        {selectedVersion ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <span className="t-body">Version {selectedVersion.versionNumber}</span>
              {selectedVersion.id !== versions[0]?.id && (
                <Button small onClick={() => setConfirmRestore(true)}>Restore this version</Button>
              )}
            </div>
            {confirmRestore && (
              <Question ask={<>Restore version {selectedVersion.versionNumber} ?</>} yes="Yes, restore" safe onYes={() => { setConfirmRestore(false); void restore(selectedVersion.versionNumber); }} onCancel={() => setConfirmRestore(false)} />
            )}
            <pre className="t-value text-ink-2 whitespace-pre-wrap break-words overflow-auto max-h-[500px]">
              {selectedVersion.techniqueMd}
            </pre>
          </>
        ) : (
          <p className="t-desc mt-1.5">Pick a version to see it.</p>
        )}
      </div>
    </div>
  );
};
