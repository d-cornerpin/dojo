import { useState, useEffect, useRef, useCallback } from 'react';
import type { SearchResult } from '@dojo/shared';
import * as api from '../lib/api';
import { Choice, Loading, LoadFailed, Pick, When } from './ui';

type SearchScope = 'both' | 'messages' | 'summaries';
type SearchMode = 'text' | 'semantic';

interface MemorySearchProps {
  agentId: string;
  onSelectResult: (summaryId: string) => void;
}

// Unified result type that handles both word and meaning results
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
  // Only the newest search's answer is shown.
  const newestRef = useRef(0);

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
      const request = ++newestRef.current;
      setError(null);
      if (!q.trim()) {
        setResults([]);
        setSearched(false);
        setLoading(false);
        return;
      }
      setLoading(true);

      if (mode === 'semantic') {
        // Vector search
        const result = await api.vectorSearchMemory(q, agentId, 20);
        if (request !== newestRef.current) return;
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
        if (request !== newestRef.current) return;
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
    // The words the search looks for; with none of three letters it looks for the whole of what was typed.
    const words = q.match(/[\p{L}\p{N}_]{3,}/gu) ?? [q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')];
    if (!q.trim()) return text;
    const parts = text.split(new RegExp(`(${words.join('|')})`, 'giu'));
    return parts.map((part, i) => (i % 2 ? <mark key={i} className="bg-warn-soft text-ink round-s px-0.5">{part}</mark> : part));
  };

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b border-hair space-y-2">
        <input
          type="search"
          className="w-full"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={mode === 'semantic' ? 'Describe what you remember' : 'Search memory'}
          aria-label="Search memory"
        />
        <div className="flex flex-wrap items-center gap-3">
          <Choice label="How to search" value={mode} onChange={setMode} options={[
            { v: 'text', l: 'Text' },
            { v: 'semantic', l: 'Meaning', off: !embeddingsAvailable, tip: embeddingsAvailable ? 'Search by meaning' : 'Not ready yet' },
          ]} />
          {mode === 'text' && (
            <Choice<SearchScope> label="Where to search" value={scope} onChange={setScope} options={[{ v: 'both', l: 'Both' }, { v: 'messages', l: 'Messages' }, { v: 'summaries', l: 'Summaries' }]} />
          )}
        </div>
      </div>

      {/* Results */}
      <div className="flex-1 overflow-y-auto p-1.5">
        {loading && <Loading />}
        {!searched && !loading && <p className="p-4 text-center t-desc">Search messages and summaries.</p>}
        {error && !loading && <LoadFailed what="search results" error={error} onRetry={() => void doSearch(query)} />}
        {searched && !error && results.length === 0 && !loading && <p className="p-4 text-center t-desc">No matches.</p>}
        {results.map((result, idx) => {
          const key = `${result.id}-${idx}`;
          const shown = (
            <>
              <div className="flex items-center gap-2 mb-1">
                <span className="badge">{result.type}</span>
                {result.similarity !== undefined && <span className="t-desc">{Math.round(result.similarity * 100)}% match</span>}
                {result.timestamp && <span className="t-desc"><When at={result.timestamp} /></span>}
              </div>
              {/* Only a summary opens in full, so only a summary is clipped. */}
              <div className={`t-desc text-ink-2 break-words${result.type === 'summary' ? ' line-clamp-2' : ''}`}>
                {mode === 'text' ? highlightMatch(result.snippet, query) : result.snippet}
              </div>
            </>
          );
          return result.type === 'summary'
            ? <Pick key={key} onClick={() => onSelectResult(result.id)}>{shown}</Pick>
            : <div key={key} className="px-2.5 py-2">{shown}</div>;
        })}
      </div>
    </div>
  );
};
