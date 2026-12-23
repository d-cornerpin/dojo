import { useState } from 'react';
import * as api from '../lib/api';
import { formatDate } from '../lib/dates';
import { isEnterNotComposing } from '../lib/enter-key';

// The Forensic tab: exact-text search over every agent's memory, to delete a wrong string that
// meaning-based search cannot find.

type Kind = 'vault' | 'summary' | 'archive' | 'project' | 'task' | 'scratchpad';

interface ForensicHit {
  kind: Kind;
  id: string;
  agentId: string | null;
  title: string | null;
  preview: string;
  createdAt: string | null;
}

interface PurgeResult {
  kind: Kind;
  id: string;
  deleted: boolean;
  error?: string;
}

const KIND_LABELS: Record<Kind, string> = {
  vault: 'Vault',
  summary: 'Summary',
  archive: 'Waiting for the Dreamer',
  project: 'Project',
  task: 'Task',
  scratchpad: 'Scratchpad',
};

const KIND_ORDER: Kind[] = ['vault', 'summary', 'archive', 'scratchpad', 'project', 'task'];

export const ForensicSearchPanel = () => {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<ForensicHit[]>([]);
  const [searched, setSearched] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [purging, setPurging] = useState(false);
  const [lastPurge, setLastPurge] = useState<{ deleted: number; total: number; failures: PurgeResult[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSearch = async (keepPurgeResult = false) => {
    const q = query.trim();
    if (q.length < 2) {
      setError('Type at least 2 characters.');
      return;
    }
    setError(null);
    setSearching(true);
    if (!keepPurgeResult) setLastPurge(null);
    try {
      const result = await api.request<{ query: string; total: number; hits: ForensicHit[] }>(
        `/memory/forensic-search?q=${encodeURIComponent(q)}`,
      );
      if (result.ok) {
        setHits(result.data.hits);
        setSelected(new Set());
        setSearched(true);
      } else {
        setError(result.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleToggle = (key: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSelectAll = () => {
    setSelected(new Set(hits.map(h => `${h.kind}:${h.id}`)));
  };
  const handleSelectNone = () => setSelected(new Set());

  const handlePurge = async () => {
    if (selected.size === 0) return;
    const items = hits
      .filter(h => selected.has(`${h.kind}:${h.id}`))
      .map(h => ({ kind: h.kind, id: h.id }));
    const confirmed = confirm(
      `Delete ${items.length} item${items.length === 1 ? '' : 's'} for good? Memories and tracker items are deleted; a summary's words are removed and its place is kept, so it is not written again; scratchpads will be cleared; matching messages are removed from conversations the Dreamer has not read yet (your chat history itself is kept).`,
    );
    if (!confirmed) return;

    setPurging(true);
    setError(null);
    try {
      const result = await api.request<{ deleted: number; total: number; results: PurgeResult[] }>(
        '/memory/forensic-purge',
        { method: 'POST', body: JSON.stringify({ items }) },
      );
      if (result.ok) {
        setLastPurge({
          deleted: result.data.deleted,
          total: result.data.total,
          failures: result.data.results.filter(r => !r.deleted),
        });
        // Re-run the search so the table reflects the deletions.
        await handleSearch(true);
      } else {
        setError(result.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPurging(false);
    }
  };

  // Group hits by kind for the display, preserving KIND_ORDER.
  const grouped = KIND_ORDER.map(kind => ({
    kind,
    rows: hits.filter(h => h.kind === kind),
  })).filter(g => g.rows.length > 0);

  return (
    <div>
      <div className="space-y-3">
        <div>
          <h3 className="scard__title">Exact text search</h3>
          <p className="scard__desc">Finds exact words in every agent's memory, tracker and notes, so you can delete them. It also covers conversations the Dreamer has not read yet.</p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => isEnterNotComposing(e) && void handleSearch()}
            placeholder="Exact text"
            aria-label="Exact text"
            className="field flex-1"
          />
          <button
            type="button"
            className="btn btn--sm btn--primary"
            onClick={() => { void handleSearch(); }}
            disabled={searching || query.trim().length < 2}
          >
            {searching ? 'Searching...' : 'Search'}
          </button>
        </div>
        {error && <div className="note--bad">{error}</div>}
        {lastPurge && (
          <div className="note--ok">
            Purged {lastPurge.deleted} of {lastPurge.total}.
            {lastPurge.failures.length > 0 && ` ${lastPurge.failures.length} failed.`}
          </div>
        )}
      </div>

      <div className="space-y-4">
        {!searched && <p className="stub__line text-center py-12">Search to see what your agents have stored.</p>}
        {searched && hits.length === 0 && <p className="stub__line text-center py-12">No matches for "{query}".</p>}
        {hits.length > 0 && (
          <>
            <div className="toolbar">
              <span className="fhelp">{hits.length} match{hits.length === 1 ? '' : 'es'}</span>
              <button type="button" className="link" onClick={handleSelectAll}>Select all</button>
              <button type="button" className="link" onClick={handleSelectNone}>Clear</button>
              <div className="toolbar__spacer" />
              <button type="button" className="btn btn--sm btn--danger" onClick={handlePurge} disabled={selected.size === 0 || purging}>
                {purging ? 'Purging...' : `Purge ${selected.size} selected`}
              </button>
            </div>

            {grouped.map(group => (
              <div key={group.kind} className="space-y-2">
                <h4 className="flabel">
                  {KIND_LABELS[group.kind]} ({group.rows.length})
                </h4>
                <div className="space-y-2">
                  {group.rows.map(hit => {
                    const key = `${hit.kind}:${hit.id}`;
                    const isSelected = selected.has(key);
                    return (
                      <label
                        key={key}
                        className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                          isSelected
                            ? 'border-cp-amber/40 bg-cp-amber/[0.06]'
                            : 'border-ui/[0.06] bg-ui/[0.02] hover:bg-ui/[0.04]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggle(key)}
                          className="mt-1 rounded border-ui/[0.15] bg-ui/[0.05] text-cp-amber focus:ring-cp-amber focus:ring-offset-0"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            {hit.title && <span className="text-ui/70 font-medium">{hit.title}</span>}
                            {hit.agentId && <span className="text-ui/40">{hit.agentId}</span>}
                            {hit.createdAt && <span className="text-ui/40">{formatDate(hit.createdAt)}</span>}
                          </div>
                          <p className="text-xs text-ui/55 mt-1 break-words whitespace-pre-wrap">
                            {hit.preview}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
};
