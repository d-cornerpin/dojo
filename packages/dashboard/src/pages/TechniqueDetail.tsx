import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { formatDate } from '../lib/dates';
import { request } from '../lib/api';
import { FilesTab, UsageTab, VersionsTab } from '../components/TechniqueDetailTabs';
import { PanelHead } from '../components/PanelHead';
import { Button, Note, Tabs } from '../components/ui';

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

// Which badge each state wears, as on the technique's card.
const stateBadge: Record<string, { cls: string; label: string }> = {
  published: { cls: 'badge--good', label: 'Published' },
  draft: { cls: 'badge--warn', label: 'Draft' },
  review: { cls: '', label: 'Review' },
  disabled: { cls: 'badge--error', label: 'Disabled' },
  archived: { cls: '', label: 'Archived' },
  needs_setup: { cls: 'badge--warn', label: 'Needs setup' },
};

const BACK = { to: '/techniques', label: 'Techniques' };

type Tab = 'overview' | 'instructions' | 'files' | 'usage' | 'versions';

export const TechniqueDetail = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [technique, setTechnique] = useState<TechniqueData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('overview');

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
    return <div className="empty"><p>Loading...</p></div>;
  }
  if (!technique) {
    // A failed read that is not a not-found must not claim the technique is
    // missing, same note the Techniques list draws for its own load failure.
    if (loadError) {
      return (
        <div className="empty">
          <Note kind="error" className="mb-3">
            Could not load this technique: {loadError}{' '}
            <Button small onClick={() => { void load(); }}>Retry</Button>
          </Note>
        </div>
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
    if (!confirm('Delete this technique? This cannot be undone.')) return;
    setActionError(null);
    const result = await request<unknown>(`/techniques/${id}`, { method: 'DELETE' });
    if (!result.ok) { setActionError(result.error); return; }
    navigate('/techniques');
  };

  return (
    <>
      <PanelHead title={technique.name} back={BACK} meta={`v${technique.version}${technique.authorAgentName ? ` · by ${technique.authorAgentName}` : ''}`}>
          <span className={`badge ${badge.cls}`}>{badge.label}</span>
          <Button small onClick={handlePublishToggle}>
            {isPublished ? 'Unpublish' : 'Publish'}
          </Button>
          <Button kind="main" small onClick={() => navigate(`/techniques/${id}/edit`)}>
            Edit
          </Button>
          <Button kind="danger" small onClick={handleDelete}>
            Delete
          </Button>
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
  <div className="scards">
    <div className="card">
      <div className="t-title mb-1.5">Description</div>
      <div className="t-desc mb-3.5" style={{ marginBottom: 0 }}>
        {technique.description || 'No description.'}
      </div>
    </div>

    {technique.tags.length > 0 && (
      <div className="card">
        <div className="t-title mb-1.5">Tags</div>
        <div className="tagrow">
          {technique.tags.map((tag) => (
            <span key={tag} className="badge badge--own">{tag}</span>
          ))}
        </div>
      </div>
    )}

    <div className="card">
      <div className="t-title mb-1.5">Stats</div>
      <div className="brow"><span className="brow__label">Pinned</span><span className="brow__val">{technique.pinned ? 'Yes' : 'No'}</span></div>
      <div className="brow"><span className="brow__label">Times used</span><span className="brow__val">{technique.usageCount}</span></div>
      <div className="brow"><span className="brow__label">Last used</span><span className="brow__val">{technique.lastUsedAt ? formatDate(technique.lastUsedAt) : 'Never'}</span></div>
      <div className="brow"><span className="brow__label">Created</span><span className="brow__val">{formatDate(technique.createdAt)}</span></div>
      <div className="brow"><span className="brow__label">Updated</span><span className="brow__val">{formatDate(technique.updatedAt)}</span></div>
      {technique.publishedAt && (
        <div className="brow"><span className="brow__label">Published</span><span className="brow__val">{formatDate(technique.publishedAt)}</span></div>
      )}
      {technique.buildProjectId && (
        <div className="brow">
          <span className="brow__label">Build project</span>
          <span className="brow__val">
            <button type="button" className="link" style={{ background: 'transparent', border: 0 }} onClick={() => navigate(`/tracker?project=${technique.buildProjectId}`)}>
              Open in Tracker
            </button>
          </span>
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
      <div className="t-desc mb-3.5" style={{ marginBottom: 0 }}>No instructions yet.</div>
    )}
  </div>
);
