import { useState, useEffect, useRef, useCallback } from 'react';
import type { SearchResult } from '@dojo/shared';
import * as api from '../lib/api';
import { formatDate } from '../lib/dates';
import { LoadFailed } from './DagTree';

type SearchScope = 'both' | 'messages' | 'summaries';
type SearchMode = 'text' | 'semantic';

interface MemorySearchProps {
  agentId: string;
  onSelectResult: (id: string, type: 'message' | 'summary') => void;
}

// Unified result type that handles both FTS and vector results
interface UnifiedResult {
  id: string;
  type: 'message' | 'summary';
  snippet: string;
  timestamp: string;
  tokenCount: number;
  similarity?: number;
  source?: 'keyword' | 'semantic';
}

export const MemorySearch = ({ agentId, onSelectResult }: MemorySearchProps) => {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('both');
  const [mode, setMode] = useState<SearchMode>('text');
  const [results, setResults] = useState<UnifiedResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [embeddingsAvailable, setEmbeddingsAvailable] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Check if embeddings are available for this agent
  useEffect(() => {
    api.getEmbeddingStatus().then((res) => {
      if (res.ok) {
        setEmbeddingsAvailable(res.data.embedded > 0);
      }
    });
  }, [agentId]);

  const doSearch = useCallback(
    async (q: string) => {
      setError(null);
      if (!q.trim()) {
        setResults([]);
        setSearched(false);
        return;
      }
      setLoading(true);

      if (mode === 'semantic') {
        // Vector search
        const result = await api.vectorSearchMemory(q, agentId, 20);
        if (result.ok) {
          setResults(
            result.data.map((r) => ({
              id: r.sourceId,
              type: r.sourceType as 'message' | 'summary',
              snippet: r.preview,
              timestamp: '',
              tokenCount: 0,
              similarity: r.similarity,
              source: 'semantic' as const,
            })),
          );
        } else {
          setResults([]);
          setError(result.error);
        }
      } else {
        // FTS search
        const result = await api.searchMemory(agentId, q, scope, 20);
        if (result.ok) {
          setResults(
            result.data.map((r: SearchResult) => ({
              ...r,
              source: 'keyword' as const,
            })),
          );
        } else {
          setResults([]);
          setError(result.error);
        }
      }

      setSearched(true);
      setLoading(false);
    },
    [agentId, scope, mode],
  );

  useEffect(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    debounceRef.current = setTimeout(() => {
      doSearch(query);
    }, mode === 'semantic' ? 500 : 300); // slightly longer debounce for semantic (API call)
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, [query, doSearch, mode]);


  const highlightMatch = (text: string, q: string) => {
    if (!q.trim()) return text;
    const parts = text.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'));
    return parts.map((part, i) => (i % 2 ? <mark key={i} className="bg-cp-amber/30 rounded px-0.5">{part}</mark> : part));
  };

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b border-ui/[0.06] space-y-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={mode === 'semantic' ? 'Describe what you remember' : 'Search memory'}
          aria-label="Search memory"
          className="finput"
        />
        <div className="flex flex-wrap items-center gap-3">
          <div className="tabs">
            <button type="button" className={`tab${mode === 'text' ? ' is-active' : ''}`} onClick={() => setMode('text')}>Text</button>
            <button
              type="button"
              className={`tab${mode === 'semantic' ? ' is-active' : ''} disabled:opacity-40 disabled:cursor-not-allowed`}
              onClick={() => setMode('semantic')}
              disabled={!embeddingsAvailable}
              title={embeddingsAvailable ? 'Search by meaning' : 'Not ready yet: your memories are still being indexed'}
            >
              Meaning
            </button>
          </div>
          {mode === 'text' && (
            <div className="tabs">
              {(['both', 'messages', 'summaries'] as SearchScope[]).map((s) => (
                <button key={s} type="button" className={`tab${scope === s ? ' is-active' : ''}`} onClick={() => setScope(s)}>{s}</button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Results */}
      <div className="flex-1 overflow-y-auto">
        {loading && <p className="p-4 text-center fhelp">Loading...</p>}
        {!searched && !loading && <p className="p-4 text-center fhelp">Search messages and summaries.</p>}
        {error && !loading && <LoadFailed what="search results" error={error} onRetry={() => void doSearch(query)} />}
        {searched && !error && results.length === 0 && !loading && <p className="p-4 text-center fhelp">No matches.</p>}
        {results.map((result, idx) => (
          <button
            key={`${result.id}-${idx}`}
            onClick={() => onSelectResult(result.id, result.type)}
            className="w-full text-left px-4 py-3 border-b border-ui/[0.06] hover:bg-ui/[0.05] transition-colors"
          >
            <div className="flex items-center gap-2 mb-1">
              <span className="tag">{result.type}</span>
              {result.similarity !== undefined && <span className="fhelp">{Math.round(result.similarity * 100)}% match</span>}
              {result.timestamp && <span className="fhelp">{formatDate(result.timestamp)}</span>}
            </div>
            {/* Only a summary opens in full, so only a summary is clipped. */}
            <div className={`text-xs text-ui/70 break-words${result.type === 'summary' ? ' line-clamp-2' : ''}`}>
              {mode === 'text' ? highlightMatch(result.snippet, query) : result.snippet}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};
