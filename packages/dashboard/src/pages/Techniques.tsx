import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ApiResponse } from '@dojo/shared';
import { TechniqueCard } from '../components/TechniqueCard';
import { PanelHead } from '../components/PanelHead';
import { useWebSocket } from '../hooks/useWebSocket';
import { request, requestForm } from '../lib/api';
import { useToast } from '../hooks/useToast';
import { Button, Cards, Loading, LoadFailed, Note, Select, Tabs } from '../components/ui';

interface Technique {
  id: string;
  name: string;
  description: string | null;
  state: string;
  tags: string[];
  authorAgentName: string | null;
  enabled: boolean;
  usageCount: number;
  lastUsedAt: string | null;
  publishedAt: string | null;
  version: number;
  // Already returned by the server (store.ts:rowToTechnique); used for the newest-first grid sort.
  createdAt: string;
  importedFrom: string | null;
  pinned: boolean;
}

const STATE_FILTERS = ['All', 'Published', 'Drafts', 'Disabled'] as const;

// Returns the whole envelope (not just the array) so `load` can tell a failed
// fetch from a genuinely empty list.
const fetchTechniques = (
  state?: string,
  tag?: string,
  search?: string,
): Promise<ApiResponse<Technique[]>> => {
  const params = new URLSearchParams();
  // 'Disabled' is the card's switch, not a stored state: `load` keeps those rows itself.
  const wanted = state === 'Published' ? 'published' : state === 'Drafts' ? 'draft' : undefined;
  if (wanted) params.set('state', wanted);
  if (tag) params.set('tag', tag);
  if (search) params.set('search', search);
  return request<Technique[]>(`/techniques?${params}`);
};

async function uploadTechniquePackage(file: File): Promise<{ techniqueId: string; needsSetup: boolean; name: string }> {
  const form = new FormData();
  form.append('file', file, file.name);
  // `requestForm` leaves Content-Type to the browser so the multipart boundary
  // matches the body, and carries the auth + CSRF headers this call needs.
  const data = await requestForm<{ techniqueId: string; needsSetup: boolean; name: string }>(
    '/techniques/import', form,
  );
  if (!data.ok) throw new Error(data.error || 'Import failed');
  return data.data;
}

type TechniquePatch = { enabled?: boolean; pinned?: boolean };
const toggleTechnique = (id: string, patch: TechniquePatch): Promise<ApiResponse<unknown>> =>
  request(`/techniques/${id}`, { method: 'PUT', body: JSON.stringify(patch) });

export const Techniques = () => {
  const navigate = useNavigate();
  const toast = useToast();
  const { subscribe, reconnectCount } = useWebSocket();
  const [techniques, setTechniques] = useState<Technique[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<string>('All');
  const [tagFilter, setTagFilter] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // The server filters the list, so tags are remembered from every successful load; otherwise
  // picking one tag would leave only that tag in the dropdown.
  const [knownTags, setKnownTags] = useState<Set<string>>(new Set());
  const allTags = [...new Set([...knownTags, ...(tagFilter ? [tagFilter] : [])])].sort();
  const filtersActive = search !== '' || stateFilter !== 'All' || tagFilter !== '';

  // Answers can arrive in any order; only the newest request may draw the list.
  const latestLoad = useRef(0);

  const load = async () => {
    const mine = ++latestLoad.current;
    const result = await fetchTechniques(
      stateFilter !== 'All' ? stateFilter : undefined,
      tagFilter || undefined,
      search || undefined,
    );
    if (mine !== latestLoad.current) return;
    setLoading(false);
    if (!result.ok) {
      // SAY SO: an empty grid reads as "you have none yet", so a failed load
      // must not blank the list. Stale rows beat no rows while the server
      // is coming back.
      setLoadError(result.error);
      return;
    }
    setLoadError(null);
    // Newest-first by createdAt: the grid is for the human, who wants the
    // freshest on top; the server sorts by usage_count for agent-tool consumers.
    const shown = stateFilter === 'Disabled' ? result.data.filter((t) => !t.enabled) : result.data;
    const sorted = [...shown].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
    setTechniques(sorted);
    setKnownTags(prev => new Set([...prev, ...result.data.flatMap(t => t.tags)]));
  };

  // The event handlers below subscribe once (the real `subscribe` never
  // changes), so calling `load` directly would freeze the mount render's
  // filters, a frame would fetch the unfiltered list and replace what the
  // owner is looking at. The ref keeps every handler on the LATEST `load`.
  const loadRef = useRef(load);
  loadRef.current = load;

  // reconnectCount: frames sent while the socket was down are gone, so a reconnect re-asks.
  useEffect(() => { load(); }, [stateFilter, tagFilter, reconnectCount]);

  // Refresh on technique events (used, created, published, updated)
  useEffect(() => {
    const unsub1 = subscribe('technique:used', () => loadRef.current());
    const unsub2 = subscribe('technique:created', () => loadRef.current());
    const unsub3 = subscribe('technique:published', () => loadRef.current());
    const unsub4 = subscribe('technique:updated', () => loadRef.current());
    const unsub5 = subscribe('technique:state_changed', () => loadRef.current());
    return () => { unsub1(); unsub2(); unsub3(); unsub4(); unsub5(); };
  }, [subscribe]);

  // Debounced search
  useEffect(() => {
    // Through the ref: the timer outlives the render that set it, and a tab or
    // tag clicked meanwhile must not be fetched under the old filters.
    const timer = setTimeout(() => loadRef.current(), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const handleChange = async (id: string, patch: TechniquePatch) => {
    const result = await toggleTechnique(id, patch);
    if (!result.ok) {
      toast.error(result.error || 'Could not change this technique');
      return;
    }
    setTechniques(prev => prev.map(t => t.id === id ? { ...t, ...patch } : t));
  };

  const handleImportClick = () => {
    setImportError(null);
    fileInputRef.current?.click();
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // reset so picking the same file twice still fires
    if (!file) return;
    setImporting(true);
    setImportError(null);
    try {
      const result = await uploadTechniquePackage(file);
      // Route to the training mat for setup. Needs_setup techniques land
      // in the trainer chat with the import context pre-loaded so the Trainer
      // walks the user through any placeholders.
      navigate(`/techniques/${result.techniqueId}/edit`);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <>
      <PanelHead title="Techniques" meta={loading || (loadError && techniques.length === 0) ? null : `${techniques.length} technique${techniques.length !== 1 ? 's' : ''}`}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            className="hidden"
            onChange={handleImportFile}
          />
          <Button busy={importing} tip="Import a .dojo.zip file" onClick={handleImportClick}>Import</Button>
          <Button kind="main" onClick={() => navigate('/techniques/new')}>
            New technique
          </Button>
      </PanelHead>

      {importError && (
        <Note kind="error" className="mb-3">
          Import failed: {importError}
        </Note>
      )}

      {loadError && (
        <div className="mb-3">
          <LoadFailed what="techniques" error={loadError} onRetry={() => { void load(); }} />
        </div>
      )}

      {/* Toolbar: search + state tabs + tag filter */}
      <div className="toolbar">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search techniques"
          aria-label="Search techniques"
        />

        <Tabs value={stateFilter} options={STATE_FILTERS.map((f) => ({ v: f, l: f }))} onChange={setStateFilter} />

        {allTags.length > 0 && (
          <Select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)} aria-label="Tag filter">
            <option value="">All tags</option>
            {allTags.map(tag => (
              <option key={tag} value={tag}>{tag}</option>
            ))}
          </Select>
        )}
      </div>

      {/* Grid */}
      {loading ? (
        <Loading />
      ) : techniques.length === 0 && !loadError && filtersActive ? (
        <div className="empty">
          <p>No techniques match these filters.</p>
        </div>
      ) : techniques.length === 0 && !loadError ? (
        // "No techniques yet" is a claim: on a failed load it would sit next to
        // the error banner and deny it, so this branch stays gated on !loadError.
        <div className="empty">
          <p>No techniques yet</p>
          <p className="t-desc">Create one, or ask an agent to save what it learned.</p>
        </div>
      ) : (
        <Cards small className="mt-4">
          {techniques.map((t) => (
            <TechniqueCard key={t.id} technique={t} onChange={handleChange} />
          ))}
        </Cards>
      )}
    </>
  );
};
