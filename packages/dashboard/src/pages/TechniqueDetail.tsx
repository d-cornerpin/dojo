import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { formatDate } from '../lib/dates';
import { request } from '../lib/api';
import { FilesTab, UsageTab, VersionsTab } from '../components/TechniqueDetailTabs';
import { PanelHead } from '../components/PanelHead';
import { stateBadge } from '../components/TechniqueCard';
import { Button, Loading, LoadFailed, Menu, Note, Question, Tabs } from '../components/ui';

// ── Types ──

interface TechniqueData {
  id: string;
  name: string;
  description: string | null;
  state: string;
  authorAgentName: string | null;
  tags: string[];
  enabled: boolean;
  pinned: boolean;
  version: number;
  usageCount: number;
  lastUsedAt: string | null;
  buildProjectId: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  instructions: string | null;
  files: Array<{ path: string; size: number; isDirectory: boolean }>;
}

const BACK = { to: '/techniques', label: 'Techniques' };

type Tab = 'overview' | 'instructions' | 'files' | 'usage' | 'versions';

export const TechniqueDetail = () => {
  const { id } = useParams<{ id: string }>();
  return <TechniqueDetailFor key={id} id={id} />;
};

// One page per technique: nothing read or asked about one can stand on another.
const TechniqueDetailFor = ({ id }: { id: string | undefined }) => {
  const navigate = useNavigate();
  const [technique, setTechnique] = useState<TechniqueData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const [asking, setAsking] = useState(false);

  const load = async () => {
    if (!id) return;
    const data = await request<TechniqueData>(`/techniques/${id}`);
    if (data.ok) setTechnique(data.data);
    // The envelope carries no status (shared/src/api.ts), so the server's own
    // words are the only not-found signal; any other failure is NOT "missing".
    else if (!data.error.includes('not found')) setLoadError(data.error);
    setLoading(false);
  };

  useEffect(() => { load(); }, [id]);

  if (loading) {
    return <Loading />;
  }
  if (!technique) {
    // A failed read that is not a not-found must not claim the technique is
    // missing, same note the Techniques list draws for its own load failure.
    if (loadError) {
      return (
        <>
          <PanelHead title="Technique" back={BACK} />
          <LoadFailed what="this technique" error={loadError} onRetry={() => { void load(); }} />
        </>
      );
    }
    return (
      <>
        <PanelHead title="Technique" back={BACK} />
        <Note kind="error" className="mb-3">Technique not found.</Note>
      </>
    );
  }

  const badge = stateBadge[technique.state] ?? stateBadge.draft;
  const isPublished = technique.state === 'published';

  const tabs: { key: Tab; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'instructions', label: 'Instructions' },
    { key: 'files', label: `Files (${technique.files.length})` },
    { key: 'usage', label: 'Usage' },
    { key: 'versions', label: `Versions (v${technique.version})` },
  ];

  const handlePublishToggle = async () => {
    setActionError(null);
    const result = isPublished
      ? await request<unknown>(`/techniques/${id}`, { method: 'PUT', body: JSON.stringify({ state: 'draft' }) })
      : await request<unknown>(`/techniques/${id}/publish`, { method: 'POST' });
    if (!result.ok) { setActionError(result.error); return; }
    load();
  };

  const handleDelete = async () => {
    setAsking(false);
    setActionError(null);
    const result = await request<unknown>(`/techniques/${id}`, { method: 'DELETE' });
    if (!result.ok) { setActionError(result.error); return; }
    navigate('/techniques');
  };

  return (
    <>
      <PanelHead title={technique.name} back={BACK} meta={`v${technique.version}${technique.authorAgentName ? ` · by ${technique.authorAgentName}` : ''}`}>
        <span className={`badge ${badge.cls}`}>{badge.label}</span>
        {!isPublished && <Button onClick={handlePublishToggle}>Publish</Button>}
        <Button kind="main" onClick={() => navigate(`/techniques/${id}/edit`)}>Edit</Button>
        <Menu label="More" items={[
          ...(isPublished ? [{ label: 'Unpublish', onPick: () => void handlePublishToggle() }] : []),
          { label: 'Delete', danger: true, onPick: () => setAsking(true) },
        ]} />
        {asking && (
          <Question ask="Delete this technique? This cannot be undone." yes="Yes, delete" onYes={() => void handleDelete()} onCancel={() => setAsking(false)} />
        )}
      </PanelHead>

      {actionError && (
        <Note kind="error" className="mb-3">
          {actionError}
        </Note>
      )}

      <div className="toolbar">
        <Tabs value={activeTab} options={tabs.map((t) => ({ v: t.key, l: t.label }))} onChange={setActiveTab} />
      </div>

      {activeTab === 'overview' && <OverviewTab technique={technique} navigate={navigate} />}
      {activeTab === 'instructions' && <InstructionsTab technique={technique} />}
      {activeTab === 'files' && <FilesTab technique={technique} />}
      {activeTab === 'usage' && <UsageTab techniqueId={technique.id} />}
      {activeTab === 'versions' && <VersionsTab techniqueId={technique.id} onRestored={load} />}
    </>
  );
};

// ── Overview Tab (read-only) ──

const OverviewTab = ({ technique, navigate }: { technique: TechniqueData; navigate: (to: string) => void }) => (
  <div className="card">
    <p className="t-body break-words">{technique.description || 'No description.'}</p>

    {technique.tags.length > 0 && (
      <div className="tagrow">
        {technique.tags.map((tag) => (
          <span key={tag} className="badge badge--own">{tag}</span>
        ))}
      </div>
    )}

    <div className="rows mt-4 pt-3 border-t border-hair">
      <div><span className="k">Pinned</span><span className="v">{technique.pinned ? 'Yes' : 'No'}</span></div>
      <div><span className="k">Times used</span><span className="v">{technique.usageCount}</span></div>
      <div><span className="k">Last used</span><span className="v">{technique.lastUsedAt ? formatDate(technique.lastUsedAt) : 'Never'}</span></div>
      <div><span className="k">Created</span><span className="v">{formatDate(technique.createdAt)}</span></div>
      <div><span className="k">Updated</span><span className="v">{formatDate(technique.updatedAt)}</span></div>
      {technique.publishedAt && (
        <div><span className="k">Published</span><span className="v">{formatDate(technique.publishedAt)}</span></div>
      )}
      {technique.buildProjectId && (
        <div>
          <span className="k">Build project</span>
          <button type="button" className="link" onClick={() => navigate(`/tracker?project=${technique.buildProjectId}`)}>Open in Tracker</button>
        </div>
      )}
    </div>
  </div>
);

// ── Instructions Tab (read-only) ──

const InstructionsTab = ({ technique }: { technique: TechniqueData }) => (
  <div className="card">
    {technique.instructions ? (
      <pre className="t-body text-ink-2 whitespace-pre-wrap break-words overflow-auto max-h-[600px]">
        {technique.instructions}
      </pre>
    ) : (
      <p className="t-desc">No instructions yet.</p>
    )}
  </div>
);
