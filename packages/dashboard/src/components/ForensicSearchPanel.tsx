import { useState } from 'react';
import * as api from '../lib/api';
import { formatDate } from '../lib/dates';
import { isEnterNotComposing } from '../lib/enter-key';
import { Button, Check, Note, Question } from './ui';

// The Forensic tab: exact-text search over every agent's memory, to delete a wrong string that
// meaning-based search cannot find.

type Kind = 'vault' | 'summary' | 'archive' | 'project' | 'task' | 'scratchpad';

interface ForensicHit {
  kind: Kind;
  id: string;
  agentName: string | null;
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
  const [limit, setLimit] = useState(0);   // the most one kind lists
  const [searchedFor, setSearchedFor] = useState<string | null>(null);   // the words the list was found by
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [purging, setPurging] = useState(false);
  const [lastPurge, setLastPurge] = useState<{ deleted: number; total: number; failures: PurgeResult[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  // `again` re-runs a finished search after a purge: its own words, and the purge line stays.
  const handleSearch = async (again?: string) => {
    const q = again ?? query.trim();
    if (q.length < 2) {
      setError('Type at least 2 characters.');
      return;
    }
    setError(null);
    setSearching(true);
    if (again === undefined) setLastPurge(null);
    try {
      const result = await api.request<{ query: string; limit: number; hits: ForensicHit[] }>(
        `/memory/forensic-search?q=${encodeURIComponent(q)}`,
      );
      if (result.ok) {
        setHits(result.data.hits);
        setLimit(result.data.limit);
        setSelected(new Set());
        setSearchedFor(q);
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
    setAsking(false);
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSelectAll = () => {
    setAsking(false);
    setSelected(new Set(hits.map(h => `${h.kind}:${h.id}`)));
  };
  const handleSelectNone = () => { setAsking(false); setSelected(new Set()); };

  const handlePurge = async () => {
    if (selected.size === 0 || searchedFor === null) return;
    const items = hits
      .filter(h => selected.has(`${h.kind}:${h.id}`))
      .map(h => ({ kind: h.kind, id: h.id }));
    setAsking(false);

    setPurging(true);
    setError(null);
    try {
      const result = await api.request<{ deleted: number; total: number; results: PurgeResult[] }>(
        '/memory/forensic-purge',
        { method: 'POST', body: JSON.stringify({ q: searchedFor, items }) },
      );
      if (result.ok) {
        setLastPurge({
          deleted: result.data.deleted,
          total: result.data.total,
          failures: result.data.results.filter(r => !r.deleted),
        });
        // Re-run the search so the table reflects the deletions.
        await handleSearch(searchedFor);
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
      <p className="t-desc mb-3">Finds exact words in every agent's memory, tracker and notes, so you can delete them. It also covers conversations the Dreamer has not read yet.</p>
      <div className="flex items-center gap-2 mb-3">
        <input
          type="search"
          value={query}
          onChange={(e) => { setAsking(false); setQuery(e.target.value); }}
          onKeyDown={(e) => isEnterNotComposing(e) && void handleSearch()}
          placeholder="Exact text"
          aria-label="Exact text"
          className="flex-1 min-w-0"
        />
        <Button kind="main" busy={searching} onClick={() => { void handleSearch(); }} disabled={query.trim().length < 2}>Search</Button>
      </div>
      {error && <Note kind="error" className="mb-3">{error}</Note>}
      {lastPurge && (
        <Note kind="good" className="mb-3">
          Purged {lastPurge.deleted} of {lastPurge.total}.
          {lastPurge.failures.length > 0 && ` ${lastPurge.failures.length} not deleted: ${[...new Set(lastPurge.failures.map(f => f.error))].join('; ')}.`}
        </Note>
      )}

      {searchedFor === null && <div className="empty"><p>Search to see what your agents have stored.</p></div>}
      {searchedFor !== null && hits.length === 0 && <div className="empty"><p>No matches for "{searchedFor}".</p></div>}
      {hits.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="t-desc">{grouped.some(g => g.rows.length === limit) && 'At least '}{hits.length} match{hits.length === 1 ? '' : 'es'} for "{searchedFor}"</span>
            <button type="button" className="link" onClick={handleSelectAll}>Select all</button>
            <button type="button" className="link" onClick={handleSelectNone}>Clear</button>
            <Button kind="danger" small className="ml-auto" busy={purging} onClick={() => setAsking(true)} disabled={selected.size === 0}>{`Purge ${selected.size} selected`}</Button>
            {asking && selected.size > 0 && (
              <Question
                ask={`Delete ${selected.size} item${selected.size === 1 ? '' : 's'} for good? Memories and tracker items are deleted; a summary's words are removed and its place is kept, so it is not written again; scratchpads will be cleared; matching messages are removed from conversations the Dreamer has not read yet (your chat history itself is kept).`}
                yes="Yes, purge" onYes={() => void handlePurge()} onCancel={() => setAsking(false)}
              />
            )}
          </div>

          {grouped.map(group => (
            <div key={group.kind}>
              <h4 className="t-label mb-2">{KIND_LABELS[group.kind]} ({group.rows.length === limit ? `newest ${limit}` : group.rows.length})</h4>
              <div className="card py-2 divide-y divide-hair">
                {group.rows.map(hit => {
                  const key = `${hit.kind}:${hit.id}`;
                  return (
                    <div key={key} className="py-1 whitespace-pre-wrap break-words">
                      <Check
                        label={hit.preview}
                        hint={[hit.title, hit.agentName, hit.createdAt && formatDate(hit.createdAt)].filter(Boolean).join(' · ')}
                        checked={selected.has(key)}
                        onChange={() => handleToggle(key)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
