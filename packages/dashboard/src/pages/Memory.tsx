import { useState, useEffect, useCallback, useRef } from 'react';
import { RECENTLY_HIDDEN_DAYS, type Summary } from '@dojo/shared';
import * as api from '../lib/api';
import type { VaultEntry, VaultStats as VaultStatsType } from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { useRequestGuard } from '../lib/load-guard';
import { DagTree } from '../components/DagTree';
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
import { Button, Choice, Loading, LoadFailed, Menu, Note, Select, Tabs } from '../components/ui';

type RightPanel = 'detail' | 'search' | 'briefing' | 'none';
type MainTab = 'dag' | 'vault' | 'hidden' | 'dreams' | 'forensic' | 'credentials' | 'contacts';

const VAULT_PAGE = 100;

const TYPES = [
  ['fact', 'Facts'], ['preference', 'Preferences'], ['decision', 'Decisions'], ['procedure', 'Procedures'],
  ['relationship', 'Relationships'], ['event', 'Events'], ['note', 'Notes'],
] as const;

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
  const [dreamNote, setDreamNote] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);
  const dreamNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (dreamNoteTimer.current) clearTimeout(dreamNoteTimer.current); }, []);
  const [dreamReports, setDreamReports] = useState<api.DreamReport[]>([]);
  const [dreamError, setDreamError] = useState<string | null>(null);
  // Always points at the latest loaders, so a dream finishing reloads with the search
  // words and filter on screen now, not the ones from when the subscription was made.
  const dreamRefresh = useRef<() => void>(() => {});

  // Action states
  const [compacting, setCompacting] = useState(false);
  const [compactResult, setCompactResult] = useState<{ ok: boolean; text: string } | null>(null);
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
  const shownAgent = useRef(agentId);
  shownAgent.current = agentId;
  const loadDag = useCallback(async () => {
    // A reload held by work that began on another agent is dropped.
    if (agentId !== shownAgent.current) return;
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

  // Load vault entries: an answer for an older keystroke never overdraws the newest search's entries or stats.
  const vaultGuard = useRequestGuard();
  const loadVault = useCallback(async () => {
    const mine = vaultGuard.begin();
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
    if (!vaultGuard.isCurrent(mine)) return;
    if (entriesResult.ok) { setVaultEntries(entriesResult.data); setVaultError(null); }
    else { setVaultEntries([]); setVaultError(entriesResult.error); }
    if (statsResult.ok) setVaultStats(statsResult.data);
    setVaultLoading(false);
  }, [vaultTypeFilter, vaultSearch, vaultLimit, mainTab, vaultGuard]);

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
    setDreamNote(result.ok ? { kind: 'info', text: result.data.message } : { kind: 'warn', text: result.error });
    if (dreamNoteTimer.current) clearTimeout(dreamNoteTimer.current);
    dreamNoteTimer.current = setTimeout(() => setDreamNote(null), 6000);
    if (result.ok) dreamRefresh.current();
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
    setCompacting(false);
    if (agentId !== shownAgent.current) return;
    if (result.ok) {
      const n = result.data.leafSummariesCreated;
      setCompactResult({ ok: true, text: `Created ${n} summar${n === 1 ? 'y' : 'ies'}` });
      loadDag();
    } else {
      setCompactResult({ ok: false, text: `Could not compact. ${result.error}` });
    }
    setTimeout(() => setCompactResult(null), 5000);
  };

  return (
    <>
      <PanelHead title="Vault" meta={mainTab === 'dag' ? (dagError || dagLoading ? null : `${summaries.length} summaries`) : vaultStats ? `${vaultStats.totalEntries} entries` : null}>
        {mainTab === 'vault' && (
          <>
            <Select aria-label="Type filter" value={vaultTypeFilter} onChange={(e) => { setVaultTypeFilter(e.target.value); setVaultLimit(VAULT_PAGE); }}>
              <option value="">All types</option>
              {TYPES.map(([type, label]) => (
                <option key={type} value={type}>{vaultStats?.byType?.[type] ? `${label} (${vaultStats.byType[type]})` : label}</option>
              ))}
              <option value="__not_owner">Not yet kept by you</option>
            </Select>
            <input
              type="search"
              placeholder="Search vault"
              aria-label="Search vault"
              value={vaultSearch}
              onChange={(e) => { setVaultSearchText(e.target.value); setVaultLimit(VAULT_PAGE); }}
              onKeyDown={(e) => isEnterNotComposing(e) && loadVault()}
            />
          </>
        )}
        {(mainTab === 'vault' || mainTab === 'hidden') && (
          <Menu label="More" items={[
            { label: 'Refresh', onPick: () => void loadVault() },
            ...(mainTab === 'vault' ? [{ label: 'Bring in memories', onPick: () => setImportOpen(true) }] : []),
          ]} />
        )}
        {mainTab === 'dag' && (
          <>
            <Select aria-label="Agent" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
            <Choice<RightPanel> label="Beside the summaries" value={[rightPanel]} onChange={(v) => setRightPanel(rightPanel === v ? 'none' : v)} options={[{ v: 'search', l: 'Search' }, { v: 'briefing', l: 'Briefing' }]} />
            <Button busy={compacting} onClick={handleCompact}>Compact now</Button>
          </>
        )}
        {mainTab === 'dreams' && <Button busy={dreaming} onClick={handleDreamNow}>Dream now</Button>}
      </PanelHead>

      <div className="toolbar">
        <Tabs value={mainTab} options={TABS.map((t) => ({ v: t.id, l: t.label }))} onChange={(t) => { setMainTab(t); setVaultLimit(VAULT_PAGE); }} />
      </div>

      {/* Vault Entries Tab (also serves the Recently hidden tab) */}
      {(mainTab === 'vault' || mainTab === 'hidden') && (
        <>
          {mainTab === 'vault' && <VaultStats stats={vaultStats} onArchivesDiscarded={loadVault} />}
          {vaultError && <LoadFailed what="vault entries" error={vaultError} onRetry={loadVault} />}
          {vaultLoading && vaultEntries.length === 0 ? (
            <Loading />
          ) : vaultError ? null : vaultEntries.length === 0 ? (
            <div className="empty">
              <p>
                {mainTab === 'hidden'
                  ? `Nothing was hidden in the last ${RECENTLY_HIDDEN_DAYS} days.`
                  : 'No vault entries yet. Your agents add them as they learn.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {vaultEntries.map((entry) => (
                <VaultEntryCard key={entry.id} entry={entry} onUpdated={loadVault} onDeleted={loadVault} />
              ))}
            </div>
          )}
          {vaultEntries.length === vaultLimit && (
            <div className="flex justify-center mt-4">
              <Button onClick={() => setVaultLimit(vaultLimit + VAULT_PAGE)}>Show older</Button>
            </div>
          )}
        </>
      )}

      {importOpen && <VaultImport onClose={() => setImportOpen(false)} onSaved={loadVault} />}

      {mainTab === 'dag' && compactResult && (
        <Note kind={compactResult.ok ? 'good' : 'error'} role="status" className="mb-3">{compactResult.text}</Note>
      )}

      {/* Side by side on a wide window, stacked on a phone. */}
      {mainTab === 'dag' && (
        <div className="card p-0 flex flex-col sm:flex-row min-h-0 sm:h-[560px] overflow-hidden">
          <div className="w-full sm:w-80 max-h-64 sm:max-h-none overflow-y-auto p-1.5 border-b sm:border-b-0 sm:border-r border-hair">
            {dagLoading ? (
              <Loading />
            ) : dagError ? (
              <LoadFailed what="summaries" error={dagError} onRetry={loadDag} />
            ) : (
              <DagTree summaries={summaries} links={links} selectedId={selectedId} onSelect={handleSelectSummary} />
            )}
          </div>
          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            {rightPanel === 'detail' && selectedId && (
              <SummaryDetail
                key={`${agentId}/${selectedId}`}
                summaryId={selectedId}
                agentId={agentId}
                onDeleted={handleDeleted}
                onUpdated={loadDag}
                onSelect={handleSelectSummary}
              />
            )}
            {rightPanel === 'search' && <MemorySearch agentId={agentId} onSelectResult={handleSearchSelect} />}
            {rightPanel === 'briefing' && <BriefingView agentId={agentId} />}
            {rightPanel === 'none' && <p className="p-4 text-center t-desc">Pick a summary, or search.</p>}
          </div>
        </div>
      )}

      {mainTab === 'forensic' && <ForensicSearchPanel />}
      {mainTab === 'contacts' && <ContactsPanel />}
      {mainTab === 'credentials' && <CredentialsPanel />}

      {/* Dreams Tab */}
      {mainTab === 'dreams' && (
        <>
          {dreamNote && <Note kind={dreamNote.kind} role="status" className="mb-3">{dreamNote.text}</Note>}
          {dreamError ? (
            <LoadFailed what="dream reports" error={dreamError} onRetry={loadDreamReports} />
          ) : dreamReports.length === 0 ? (
            <div className="empty"><p>No dream reports yet. Dreams run each night, or press Dream now.</p></div>
          ) : (
            <div className="space-y-3">
              {dreamReports.map((report) => (
                <article key={report.id} className="card">
                  <p className="t-desc mb-2">
                    {formatDate(report.createdAt)}
                    {report.durationMs ? ` · took ${(report.durationMs / 1000).toFixed(1)}s` : ''}
                  </p>
                  <pre className="t-body text-ink-2 whitespace-pre-wrap break-words">{report.reportText}</pre>
                </article>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
};
