import { Question } from './Question';
import { useState, useEffect, useRef } from 'react';
import { formatDate } from '../lib/dates';
import { request } from '../lib/api';
import { formatFileSize } from './composer-restore';
import { useToast } from '../hooks/useToast';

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
      <div className="tile w-full sm:w-64 overflow-y-auto max-h-[500px]" style={{ padding: 10 }}>
        {dirs.map(d => (
          <div key={d.path} className="fhelp break-all">{'\u{1F4C1}'} {d.path}/</div>
        ))}
        {files.map(f => (
          <button
            key={f.path}
            type="button"
            onClick={() => loadFile(f.path)}
            className={`w-full text-left text-xs py-1.5 px-2 rounded break-all transition-colors ${
              selectedFile === f.path ? 'bg-ui/[0.08] text-ui' : 'text-secondary hover:bg-ui/[0.05]'
            }`}
          >
            {'\u{1F4C4}'} {f.path} <span className="text-tertiary ml-1">({formatFileSize(f.size)})</span>
          </button>
        ))}
        {files.length === 0 && <p className="fhelp">No files yet.</p>}
      </div>

      <div className="tile flex-1 min-w-[16rem]">
        {selectedFile ? (
          loadingFile ? (
            <p className="fhelp">Loading...</p>
          ) : (
            <div>
              <div className="fhelp break-all mb-2">{selectedFile}</div>
              {fileError ? (
                <p className="note--bad">Could not read the file: {fileError}</p>
              ) : (
                <pre className="text-xs text-secondary font-mono whitespace-pre-wrap break-words overflow-auto max-h-[500px]">{fileContent}</pre>
              )}
            </div>
          )
        ) : (
          <p className="fhelp">Pick a file to see it.</p>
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

  if (loading) return <p className="fhelp">Loading...</p>;
  if (error) {
    return (
      <div className="note--bad">
        Could not load usage: {error}{' '}
        <button type="button" className="btn btn--sm" onClick={() => setAttempt(n => n + 1)}>Retry</button>
      </div>
    );
  }
  if (usage.length === 0) {
    return <div className="tile"><div className="scard__desc" style={{ marginBottom: 0 }}>No usage recorded yet.</div></div>;
  }

  return (
    <div className="tile overflow-auto" style={{ padding: 0 }}>
      <div className="scard__desc p-3" style={{ marginBottom: 0 }}>Spent in turns that used it, last 30 days: ${spent.toFixed(2)}</div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-tertiary border-b border-ui/[0.06]">
            <th className="text-left p-3">Agent</th>
            <th className="text-left p-3">When</th>
            <th className="text-left p-3">Notes</th>
          </tr>
        </thead>
        <tbody>
          {usage.map(u => (
            <tr key={u.id} className="border-b border-ui/[0.06]">
              <td className="p-3 break-words">{u.agentName ?? u.agentId.slice(0, 8)}</td>
              <td className="p-3 text-secondary">{formatDate(u.usedAt)}</td>
              <td className="p-3 text-secondary break-words">{u.notes ?? '-'}</td>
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

  if (loading) return <p className="fhelp">Loading...</p>;
  if (error) {
    return (
      <div className="note--bad">
        Could not load versions: {error}{' '}
        <button type="button" className="btn btn--sm" onClick={() => setAttempt(n => n + 1)}>Retry</button>
      </div>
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
            className={`tile w-full text-left break-words transition-colors ${
              selectedVersion?.id === v.id ? 'ring-1 ring-cp-amber/40' : 'hover:bg-ui/[0.05]'
            }`}
            style={{ padding: 12 }}
          >
            <div className="text-sm">Version {v.versionNumber}</div>
            <div className="fhelp">{v.changeSummary ?? 'No description'}</div>
            <div className="text-[10px] text-tertiary mt-0.5">
              {v.changedBy ?? 'Dojo'} &middot; {formatDate(v.createdAt)}
            </div>
          </button>
        ))}
      </div>

      <div className="tile relative flex-1 min-w-[16rem]">
        {selectedVersion ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <span className="text-sm">Version {selectedVersion.versionNumber}</span>
              {selectedVersion.id !== versions[0]?.id && (
                <button type="button" onClick={() => setConfirmRestore(true)} className="btn btn--sm">Restore this version</button>
              )}
            </div>
            {confirmRestore && (
              <Question className="card-confirm" onCancel={() => setConfirmRestore(false)}>
                Restore version {selectedVersion.versionNumber}?
                <button type="button" onClick={() => setConfirmRestore(false)} className="btn btn--sm">Cancel</button>
                <button type="button" onClick={() => { setConfirmRestore(false); void restore(selectedVersion.versionNumber); }} className="btn btn--sm btn--primary">Yes, restore</button>
              </Question>
            )}
            <pre className="text-xs text-secondary font-mono whitespace-pre-wrap break-words overflow-auto max-h-[500px]">
              {selectedVersion.techniqueMd}
            </pre>
          </>
        ) : (
          <p className="fhelp">Pick a version to see it.</p>
        )}
      </div>
    </div>
  );
};
