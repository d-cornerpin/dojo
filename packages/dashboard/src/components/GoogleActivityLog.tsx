import { useState, useEffect, useRef } from 'react';
import { formatTimeOnly } from '../lib/dates';
import { getAgents, request } from '../lib/api';
import { LoadFailed, Loading, Select } from './ui';

// The activity table behind the Google and Microsoft cards.

interface ActivityEntry {
  id: string;
  agentId: string;
  agentName: string | null;
  action: string;
  actionType: 'read' | 'write';
  details: string | null;
  success: boolean;
  error: string | null;
  createdAt: string;
}

const DETAIL_LABELS = [
  ['to', 'To'], ['subject', 'Subject'], ['query', 'Query'], ['title', 'Title'], ['documentId', 'Doc'],
  ['spreadsheetId', 'Sheet'], ['messageId', 'Msg'], ['chatId', 'Chat'], ['filePath', 'File'], ['email', 'Shared with'],
] as const;

export const ActivityLog = ({ source, byAgent }: { source: 'google' | 'microsoft'; byAgent?: boolean }) => {
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [filterType, setFilterType] = useState<'all' | 'read' | 'write'>('all');
  const [filterAgent, setFilterAgent] = useState('');
  const [agents, setAgents] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request's answer is applied (older or post-unmount ones are dropped).
  const seq = useRef(0);

  useEffect(() => { loadEntries(); return () => { seq.current++; }; }, [filterType, filterAgent]);

  // Ended agents too: the log keeps what they did.
  useEffect(() => {
    if (byAgent) void getAgents({ all: true }).then((r) => { if (r.ok) setAgents(r.data); });
  }, [byAgent]);

  const loadEntries = async () => {
    const mine = ++seq.current;
    setLoading(true);
    let url = `/${source}/activity?limit=50`;
    if (filterType !== 'all') url += `&type=${filterType}`;
    if (filterAgent) url += `&agent=${encodeURIComponent(filterAgent)}`;

    const result = await request<ActivityEntry[]>(url);
    if (mine !== seq.current) return;
    if (result.ok) { setEntries(result.data); setError(null); } else { setEntries([]); setError(result.error); }
    setLoading(false);
  };

  const formatAction = (action: string) => action.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

  const formatDetails = (entry: ActivityEntry): string => {
    let d: Record<string, unknown> | null = null;
    try { d = entry.details ? JSON.parse(entry.details) : null; } catch { return ''; }
    if (!d) return '';
    return DETAIL_LABELS.filter(([key]) => d[key]).map(([key, label]) => `${label}: ${d[key]}`).join(' | ');
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <Select aria-label="Filter by action" value={filterType} onChange={(e) => setFilterType(e.target.value as 'all' | 'read' | 'write')}>
          <option value="all">All actions</option>
          <option value="read">Reads only</option>
          <option value="write">Writes only</option>
        </Select>
        {byAgent && (
          <Select aria-label="Filter by agent" value={filterAgent} onChange={(e) => setFilterAgent(e.target.value)}>
            <option value="">All agents</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        )}
      </div>

      {loading ? (
        <Loading />
      ) : error ? (
        <LoadFailed what="activity" error={error} onRetry={() => void loadEntries()} />
      ) : entries.length === 0 ? (
        <p className="t-desc">No activity yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full t-desc">
            <thead>
              <tr className="text-ink-2 border-b border-hair">
                {['Time', 'Agent', 'Action', 'Type', 'Details'].map((h) => (
                  <th key={h} className="text-left py-1.5 pr-2 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {entries.map(entry => (
                <tr key={entry.id} className="border-b border-hair align-top">
                  <td className="py-1.5 pr-2 text-ink-2">{formatTimeOnly(entry.createdAt)}</td>
                  <td className="py-1.5 pr-2 text-ink-2">{entry.agentName ?? entry.agentId.slice(0, 8)}</td>
                  <td className="py-1.5 pr-2 text-ink">{formatAction(entry.action)}</td>
                  <td className="py-1.5 pr-2">
                    <span className={`badge ${entry.actionType === 'write' ? 'badge--on' : 'text-ink-2'}`}>{entry.actionType}</span>
                    {!entry.success && <span className="badge text-error-ink">failed</span>}
                  </td>
                  <td className="py-1.5 text-ink-2 break-all">{formatDetails(entry)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export const GoogleActivityLog = () => <ActivityLog source="google" byAgent />;
