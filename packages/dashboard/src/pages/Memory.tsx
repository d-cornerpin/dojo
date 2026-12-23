import { useState, useEffect, useCallback, useRef } from 'react';
import { RECENTLY_HIDDEN_DAYS, type Summary } from '@dojo/shared';
import * as api from '../lib/api';
import type { VaultEntry, VaultStats as VaultStatsType } from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { DagTree, LoadFailed } from '../components/DagTree';
import { SummaryDetail } from '../components/SummaryDetail';
import { MemorySearch } from '../components/MemorySearch';
import { BriefingView } from '../components/BriefingView';
import { VaultEntryCard } from '../components/VaultEntryCard';
import { VaultStats } from '../components/VaultStats';
import { ForensicSearchPanel } from '../components/ForensicSearchPanel';
import { CredentialsPanel } from '../components/CredentialsPanel';
import { ContactsPanel } from '../components/ContactsPanel';
import { VaultImport } from '../components/VaultImport';
import { formatDate } from '../lib/dates';
import { isEnterNotComposing } from '../lib/enter-key';
import { PanelHead } from '../components/PanelHead';

type RightPanel = 'detail' | 'search' | 'briefing' | 'none';
type MainTab = 'dag' | 'vault' | 'hidden' | 'dreams' | 'forensic' | 'credentials' | 'contacts';

const VAULT_PAGE = 100;

const TABS: { id: MainTab; label: string }[] = [
  { id: 'vault', label: 'Entries' },
  { id: 'hidden', label: 'Recently hidden' },
  { id: 'dag', label: 'Summaries' },
  { id: 'dreams', label: 'Dreams' },
  { id: 'forensic', label: 'Find and delete' },
  { id: 'contacts', label: 'Contacts' },
  { id: 'credentials', label: 'Credentials' },
];

export const Memory = () => {
  // Agent selection, default to 'primary' alias (server resolves to actual ID)
  const [agentId, setAgentId] = useState('primary');
  const [agents, setAgents] = useState<{ id: string; name: string }[]>([]);

  // DAG state
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [links, setLinks] = useState<{ summaryId: string; parentIds: string[] }[]>([]);
  const [dagLoading, setDagLoading] = useState(true);
  const [dagError, setDagError] = useState<string | null>(null);

  // Selection and panels
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rightPanel, setRightPanel] = useState<RightPanel>('none');

  // Tab state
  const [mainTab, setMainTab] = useState<MainTab>('vault');

  // Vault state
  const [vaultEntries, setVaultEntries] = useState<VaultEntry[]>([]);
  const [vaultStats, setVaultStats] = useState<VaultStatsType | null>(null);
  const [vaultLoading, setVaultLoading] = useState(true);
  const [vaultTypeFilter, setVaultTypeFilter] = useState<string>('');
  const [vaultLimit, setVaultLimit] = useState(VAULT_PAGE);
  const [vaultSearch, setVaultSearchText] = useState('');
  const [dreaming, setDreaming] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [dreamNote, setDreamNote] = useState<string | null>(null);
  const dreamNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (dreamNoteTimer.current) clearTimeout(dreamNoteTimer.current); }, []);
  const [dreamReports, setDreamReports] = useState<api.DreamReport[]>([]);
  const [dreamError, setDreamError] = useState<string | null>(null);
  // Always points at the latest loaders, so a dream finishing reloads with the search
  // words and filter on screen now, not the ones from when the subscription was made.
  const dreamRefresh = useRef<() => void>(() => {});

  // Action states
  const [compacting, setCompacting] = useState(false);
  const [compactResult, setCompactResult] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const { subscribe } = useWebSocket();

  // Load agents list and set default to primary agent
  useEffect(() => {
    const load = async () => {
      const [agentResult, primaryResult] = await Promise.all([
        api.getAgents(),
        api.getSetting('primary_agent_id'),
      ]);
      if (agentResult.ok) {
        setAgents(agentResult.data.map((a) => ({ id: a.id, name: a.name })));
        const ids = agentResult.data.map((a) => a.id);
        const primaryId = primaryResult.ok ? primaryResult.data.value : null;
        // The box and the tree must name the same agent: an id the list does not hold is replaced.
        setAgentId((cur) => ids.includes(cur) ? cur : primaryId && ids.includes(primaryId) ? primaryId : (ids[0] ?? cur));
      }
    };
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Load DAG. A request counter makes late answers lose: a slow answer for the
  // previous agent must not overdraw the new agent's DAG (and must not clear
  // the spinner the newest request still needs).
  const dagSeq = useRef(0);
  const loadDag = useCallback(async () => {
    const mine = ++dagSeq.current;
    setDagLoading(true);
    const result = await api.getMemoryDag(agentId);
    if (mine !== dagSeq.current) return;
    if (result.ok) {
      setSummaries(result.data.summaries);
      setLinks(result.data.links);
      setDagError(null);
    } else {
      setSummaries([]);
      setLinks([]);
      setDagError(result.error);
    }
    setDagLoading(false);
  }, [agentId]);

  useEffect(() => {
    loadDag();
    setSelectedId(null);
    setRightPanel('none');
  }, [loadDag]);

  // Subscribe to real-time memory events
  useEffect(() => {
    const unsubCompaction = subscribe('memory:compaction', (event) => {
      if ('agentId' in event && event.agentId === agentId) {
        loadDag();
      }
    });
    const unsubDream = subscribe('dream:complete', () => { dreamRefresh.current(); });
    return () => {
      unsubCompaction();
      unsubDream();
    };
  }, [subscribe, agentId, loadDag]);

  // Load vault entries, same counter: an answer for an older keystroke never
  // overdraws the newest search's entries or stats.
  const vaultSeq = useRef(0);
  const loadVault = useCallback(async () => {
    const mine = ++vaultSeq.current;
    setVaultLoading(true);
    // The type filter and search belong to the Entries tab only.
    const typeFilter = mainTab === 'vault' ? vaultTypeFilter : '';
    const search = mainTab === 'vault' ? vaultSearch : '';
    const [entriesResult, statsResult] = await Promise.all([
      api.getVaultEntries({
        // "Not yet kept by you" is not a type: it asks for unconfirmed memories of every type.
        ...(typeFilter === '__not_owner'
          ? { notFromOwner: true }
          : { type: typeFilter || undefined }),
        search: search || undefined,
        hidden: mainTab === 'hidden',
        limit: vaultLimit,
      }),
      api.getVaultStats(),
    ]);
    if (mine !== vaultSeq.current) return; // a newer search was asked; its answer wins
    if (entriesResult.ok) { setVaultEntries(entriesResult.data); setVaultError(null); }
    else { setVaultEntries([]); setVaultError(entriesResult.error); }
    if (statsResult.ok) setVaultStats(statsResult.data);
    setVaultLoading(false);
  }, [vaultTypeFilter, vaultSearch, vaultLimit, mainTab]);

  const loadDreamReports = useCallback(async () => {
    const result = await api.getDreamHistory(5);
    if (result.ok) { setDreamReports(result.data); setDreamError(null); }
    else { setDreamReports([]); setDreamError(result.error); }
  }, []);
  dreamRefresh.current = () => { loadVault(); loadDreamReports(); };

  useEffect(() => {
    if (mainTab === 'vault' || mainTab === 'hidden') loadVault();
    if (mainTab === 'dreams') loadDreamReports();
  }, [mainTab, loadVault, loadDreamReports]);

  const handleDreamNow = async () => {
    setDreaming(true);
    const result = await api.triggerDream();
    setDreaming(false);
    if (!result.ok) {
      setDreamNote(result.error);
      if (dreamNoteTimer.current) clearTimeout(dreamNoteTimer.current);
      dreamNoteTimer.current = setTimeout(() => setDreamNote(null), 6000);
      return;
    }
    loadVault();
    loadDreamReports();
  };

  const handleSelectSummary = (id: string) => {
    setSelectedId(id);
    setRightPanel('detail');
  };

  const handleSearchSelect = (id: string, type: 'message' | 'summary') => {
    if (type === 'summary') {
      setSelectedId(id);
      setRightPanel('detail');
    }
  };

  const handleDeleted = () => {
    setSelectedId(null);
    setRightPanel('none');
    loadDag();
  };

  const handleCompact = async () => {
    setCompacting(true);
    setCompactResult(null);
    const result = await api.triggerCompaction(agentId);
    if (result.ok) {
      const n = result.data.leafSummariesCreated;
      setCompactResult(`Created ${n} summar${n === 1 ? 'y' : 'ies'}`);
      loadDag();
    } else {
      setCompactResult(`Error: could not compact. ${result.error}`);
    }
    setCompacting(false);
    setTimeout(() => setCompactResult(null), 5000);
  };

  return (
    <>
      <PanelHead title="Vault" meta={vaultStats ? `${vaultStats.totalEntries} entries` : null}>
          {mainTab === 'vault' && (
            <>
              <select
                className="field field--select"
                aria-label="Type filter"
                value={vaultTypeFilter}
                onChange={(e) => { setVaultTypeFilter(e.target.value); setVaultLimit(VAULT_PAGE); }}
              >
                <option value="">All types</option>
                <option value="fact">Facts</option>
                <option value="preference">Preferences</option>
                <option value="decision">Decisions</option>
                <option value="procedure">Procedures</option>
                <option value="relationship">Relationships</option>
                <option value="event">Events</option>
                <option value="note">Notes</option>
                <option value="__not_owner">Not yet kept by you</option>
              </select>
              <input
                className="field"
                type="text"
                placeholder="Search vault"
                aria-label="Search vault"
                value={vaultSearch}
                onChange={(e) => { setVaultSearchText(e.target.value); setVaultLimit(VAULT_PAGE); }}
                onKeyDown={(e) => isEnterNotComposing(e) && loadVault()}
              />
            </>
          )}
          {mainTab === 'dag' && (
            <>
              <select
                className="field field--select"
                aria-label="Agent"
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
              <button
                type="button"
                className={`btn btn--sm${rightPanel === 'search' ? ' btn--primary' : ''}`}
                onClick={() => setRightPanel(rightPanel === 'search' ? 'none' : 'search')}
              >
                Search
              </button>
            </>
          )}
      </PanelHead>

      <div className="toolbar">
        <div className="tabs" role="tablist">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={mainTab === tab.id}
              className={`tab${mainTab === tab.id ? ' is-active' : ''}`}
              onClick={() => { setMainTab(tab.id); setVaultLimit(VAULT_PAGE); }}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Vault Entries Tab (also serves the Recently hidden tab) */}
      {(mainTab === 'vault' || mainTab === 'hidden') && (
        <>
          {mainTab === 'vault' && (
            <VaultStats stats={vaultStats} loading={vaultLoading} onArchivesDiscarded={loadVault} />
          )}
          {vaultError && <LoadFailed what="vault entries" error={vaultError} onRetry={loadVault} />}
          {vaultLoading && vaultEntries.length === 0 ? (
            <div className="stub"><p className="stub__line">Loading vault entries...</p></div>
          ) : vaultError ? null : vaultEntries.length === 0 ? (
            <div className="stub">
              <p className="stub__line">
                {mainTab === 'hidden'
                  ? `Nothing was hidden in the last ${RECENTLY_HIDDEN_DAYS} days.`
                  : 'No vault entries yet. Your agents add them as they learn.'}
              </p>
            </div>
          ) : (
            vaultEntries.map((entry, i) => (
              <VaultEntryCard
                key={entry.id}
                entry={entry}
                index={i}
                onUpdated={loadVault}
                onDeleted={loadVault}
              />
            ))
          )}
          <div className="flex gap-2" style={{ marginTop: 16 }}>
            <button type="button" className="btn btn--sm" onClick={loadVault}>Refresh</button>
            {vaultEntries.length === vaultLimit && (
              <button type="button" className="btn btn--sm" onClick={() => setVaultLimit(vaultLimit + VAULT_PAGE)}>Show older</button>
            )}
            {mainTab === 'vault' && (
              <button type="button" className="btn btn--sm" onClick={() => setImportOpen(true)}>Bring in memories</button>
            )}
          </div>
        </>
      )}

      {importOpen && <VaultImport onClose={() => setImportOpen(false)} onSaved={loadVault} />}

      {/* Side by side on a wide window, stacked on a phone. */}
      {mainTab === 'dag' && (
        <div className="flex flex-col sm:flex-row min-h-0 sm:h-[560px]">
          <div className="w-full sm:w-80 max-h-64 sm:max-h-none border-r border-ui/[0.06] flex flex-col bg-ui/[0.03]">
            <div className="px-4 py-2 border-b border-ui/[0.06] flex items-center justify-between">
              <span className="flabel">Summaries</span>
              {!dagError && <span className="flabel">{summaries.length}</span>}
            </div>
            <div className="flex-1 overflow-y-auto">
              {dagLoading ? (
                <p className="p-4 text-center fhelp">Loading...</p>
              ) : dagError ? (
                <LoadFailed what="summaries" error={dagError} onRetry={loadDag} />
              ) : (
                <DagTree summaries={summaries} links={links} selectedId={selectedId} onSelect={handleSelectSummary} />
              )}
            </div>
          </div>
          <div className="flex-1 flex flex-col bg-transparent min-w-0">
            {rightPanel === 'detail' && selectedId && (
              <SummaryDetail
                summaryId={selectedId}
                agentId={agentId}
                onDeleted={handleDeleted}
                onUpdated={loadDag}
                onSelect={handleSelectSummary}
              />
            )}
            {rightPanel === 'search' && <MemorySearch agentId={agentId} onSelectResult={handleSearchSelect} />}
            {rightPanel === 'briefing' && <BriefingView agentId={agentId} />}
            {rightPanel === 'none' && <p className="p-4 text-center fhelp">Pick a summary, or search.</p>}
          </div>
        </div>
      )}

      {/* DAG actions row. Compact / Briefing live here so the DAG view
          keeps its full operator set. */}
      {mainTab === 'dag' && (
        <div className="toolbar" style={{ marginTop: 14 }}>
          <button type="button" className="btn btn--sm" onClick={handleCompact} disabled={compacting}>
            {compacting ? 'Compacting...' : 'Compact now'}
          </button>
          <button
            type="button"
            className={`btn btn--sm${rightPanel === 'briefing' ? ' btn--primary' : ''}`}
            onClick={() => setRightPanel(rightPanel === 'briefing' ? 'none' : 'briefing')}
          >
            Briefing
          </button>
          {compactResult && (
            <span role="status" className={compactResult.startsWith('Error') ? 'note--bad' : 'note--ok'}>{compactResult}</span>
          )}
        </div>
      )}

      {mainTab === 'forensic' && <ForensicSearchPanel />}
      {mainTab === 'contacts' && <ContactsPanel />}
      {mainTab === 'credentials' && <CredentialsPanel />}

      {/* Dreams Tab */}
      {mainTab === 'dreams' && (
        <>
          <div className="toolbar">
            <span className="toolbar__label">Dream reports</span>
            <div className="toolbar__spacer" />
            <button type="button" className="btn btn--sm" onClick={handleDreamNow} disabled={dreaming}>
              {dreaming ? 'Dreaming...' : 'Dream now'}
            </button>
            {dreamNote && <span className="note--warn" role="status">{dreamNote}</span>}
          </div>
          {dreamError ? (
            <LoadFailed what="dream reports" error={dreamError} onRetry={loadDreamReports} />
          ) : dreamReports.length === 0 ? (
            <div className="stub">
              <p className="stub__line">
                No dream reports yet. Dreams run each night, or press Dream now.
              </p>
            </div>
          ) : (
            dreamReports.map((report, i) => (
              <article
                key={report.id}
                className="tile anim"
                style={{ '--ci': `${i * 40}ms`, marginBottom: 12 } as React.CSSProperties}
              >
                <p className="fhelp mb-2">
                  {formatDate(report.createdAt)}
                  {report.durationMs ? ` · took ${(report.durationMs / 1000).toFixed(1)}s` : ''}
                </p>
                <pre className="text-xs text-ui/70 whitespace-pre-wrap break-words font-mono leading-relaxed">
                  {report.reportText}
                </pre>
              </article>
            ))
          )}
        </>
      )}
    </>
  );
};
