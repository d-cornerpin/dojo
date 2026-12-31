import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { request } from '../lib/api';
import { FilesTab, UsageTab, VersionsTab } from '../components/TechniqueDetailTabs';
import { PanelHead } from '../components/PanelHead';
import { badgeOf, stateBadge, type TechniqueData } from '../components/TechniqueCard';
import { Button, Loading, LoadFailed, Menu, Note, Question, Tabs, When } from '../components/ui';

// ── Types ──

interface TechniquePage extends TechniqueData {
  buildProjectId: string | null;
  updatedAt: string;
  instructions: string | null;
  reviewRevision?: string;
  learnedItems?: Array<{ kind: 'practice' | 'lesson'; text: string }>;
  sameJob?: Array<{ id: string; name: string; state: string; differs?: string }>;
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
  const [technique, setTechnique] = useState<TechniquePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const [asking, setAsking] = useState(false);

  const load = async () => {
    if (!id) return;
    const data = await request<TechniquePage>(`/techniques/${id}`);
    setLoadError(null);
    if (data.ok) setTechnique(data.data);
    // The envelope carries no status (shared/src/api.ts), so the server's own
    // words are the only not-found signal; any other failure is NOT "missing".
    else if (data.error.includes('not found')) setTechnique(null);
    else setLoadError(data.error);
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

  const badge = badgeOf(technique);
  const isPublished = technique.state === 'published';
  const isLearnedDraft = !!technique.learnedFrom && !isPublished;
  const reviewing = isLearnedDraft && activeTab === 'instructions';

  const tabs: { key: Tab; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'instructions', label: 'Instructions' },
    { key: 'files', label: `Files (${technique.files.length})` },
    { key: 'usage', label: 'Usage' },
    { key: 'versions', label: `Versions (v${technique.version})` },
  ];

  const toList = () => navigate('/techniques');
  const send = async (path: string, init: RequestInit, done: () => void = () => void load()) => {
    setActionError(null);
    const result = await request<unknown>(`/techniques/${id}${path}`, init);
    if (result.ok) done(); else setActionError(result.error);
  };
  const setState = (state: string, done?: () => void) => send('', { method: 'PUT', body: JSON.stringify({ state }) }, done);
  // A learned draft is approved as this page shows it; the server refuses when it has changed since.
  const publish = () => send('/publish', { method: 'POST', ...(isLearnedDraft && { headers: { 'X-Technique-Review': technique.reviewRevision ?? '' } }) });
  const refusal = actionError && <Note kind="error" className="mb-3">{actionError}</Note>;

  return (
    <>
      <PanelHead title={technique.name} back={BACK} meta={`v${technique.version}${technique.authorAgentName ? ` · by ${technique.authorAgentName}` : ''}`}>
        <span className={`badge ${badge.cls}`}>{badge.label}</span>
        {!isPublished && !isLearnedDraft && <Button onClick={() => void publish()}>Publish</Button>}
        {isLearnedDraft && !reviewing && <Button kind="main" onClick={() => setActiveTab('instructions')}>Review draft</Button>}
        <Button kind={isLearnedDraft ? 'quiet' : 'main'} onClick={() => navigate(`/techniques/${id}/edit`)}>Edit</Button>
        <Menu label="More" items={[
          ...(isPublished ? [{ label: 'Unpublish', onPick: () => void setState('draft') }] : []),
          { label: 'Delete', danger: true, onPick: () => setAsking(true) },
        ]} />
        {asking && (
          <Question ask="Delete this technique? This cannot be undone." yes="Yes, delete" onYes={() => { setAsking(false); void send('', { method: 'DELETE' }, toList); }} onCancel={() => setAsking(false)} />
        )}
      </PanelHead>

      {!reviewing && refusal}
      {loadError && <div className="mb-3"><LoadFailed what="this technique" error={loadError} onRetry={() => { void load(); }} /></div>}

      <div className="toolbar">
        <Tabs value={activeTab} options={tabs.map((t) => ({ v: t.key, l: t.label }))} onChange={setActiveTab} />
      </div>

      {technique.learnedFrom && (activeTab === 'overview' || activeTab === 'instructions') && <LearnedFrom items={technique.learnedItems ?? []} />}
      {activeTab === 'overview' && <OverviewTab technique={technique} navigate={navigate} />}
      {activeTab === 'instructions' && !!technique.sameJob?.length && (
        <Note kind="warn" className="mb-3">
          For nearly the same job:{' '}
          {technique.sameJob.map((t, i) => (
            <span key={t.id}>{i > 0 && ', '}<button type="button" className="link" onClick={() => navigate(`/techniques/${t.id}`)}>{t.name}</button> ({(stateBadge[t.state] ?? stateBadge.draft).label.toLowerCase()})</span>
          ))}. Keep one, or make clear when each is for.
          {technique.sameJob.filter((t) => t.differs).map((t) => <p key={t.id} className="mt-2 break-words">{`Differs from "${t.name}", as first drafted: ${t.differs}`}</p>)}
        </Note>
      )}
      {activeTab === 'instructions' && <InstructionsTab technique={technique} />}
      {reviewing && (
        <div className="mt-4">
          <p className="t-desc mb-3">About {wordsIn(technique.instructions ?? '').toLocaleString()} words. An agent reads them all each time it uses this technique.</p>
          <Note className="mb-3">Before you approve: is it clear when to use this, when not to, and how to check the result? Take out private details, and look at any attached files.</Note>
          {refusal}
          <div className="toolbar">
            <Button kind="main" disabled={!technique.instructions?.trim() || !technique.reviewRevision} onClick={() => void publish()}>Approve and publish</Button>
            <Button onClick={() => { setActionError(null); void load(); }}>Reload draft</Button>
            {technique.state === 'archived'
              ? <Button onClick={() => void setState('draft')}>Bring back</Button>
              : <Button onClick={() => void setState('archived', toList)}>Put away</Button>}
          </div>
          <p className="t-desc">Once put away, the Dojo does not learn this again until you bring it back, delete it, or save another technique that fits the work better.</p>
        </div>
      )}
      {activeTab === 'files' && <FilesTab technique={technique} />}
      {activeTab === 'usage' && <UsageTab techniqueId={technique.id} />}
      {activeTab === 'versions' && <VersionsTab techniqueId={technique.id} onRestored={load} />}
    </>
  );
};

/** Counted in every script, also where no spaces stand between words. */
const wordsIn = (text: string) => [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)].filter((s) => s.isWordLike).length;

// ── What a learned technique was drafted from ──

const LearnedFrom = ({ items }: { items: NonNullable<TechniquePage['learnedItems']> }) => (
  <div className="mb-3">
    <p className="t-label">Learned from</p>
    {items.map((item, i) => (
      <p key={i} className="t-desc break-words">
        {item.kind === 'practice' ? 'Repeated work' : 'Lesson'}: {item.text}
      </p>
    ))}
    <p className="t-desc">{items.length > 0 ? 'This is all the Dojo looked at that night; some of it may have led to other drafts.' : 'Past work. No list of it was kept.'}</p>
  </div>
);

// ── Overview Tab (read-only) ──

const OverviewTab = ({ technique, navigate }: { technique: TechniquePage; navigate: (to: string) => void }) => (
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
      <div><span className="k">Last used</span><span className="v">{technique.lastUsedAt ? <When at={technique.lastUsedAt} /> : 'Never'}</span></div>
      <div><span className="k">Created</span><span className="v"><When at={technique.createdAt} /></span></div>
      <div><span className="k">Updated</span><span className="v"><When at={technique.updatedAt} /></span></div>
      {technique.publishedAt && (
        <div><span className="k">Published</span><span className="v"><When at={technique.publishedAt} /></span></div>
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

const InstructionsTab = ({ technique }: { technique: TechniquePage }) => (
  <div className="card">
    {technique.instructions ? (
      <pre className="t-body text-ink-2 whitespace-pre-wrap break-words">
        {technique.instructions}
      </pre>
    ) : (
      <p className="t-desc">No instructions yet.</p>
    )}
  </div>
);
