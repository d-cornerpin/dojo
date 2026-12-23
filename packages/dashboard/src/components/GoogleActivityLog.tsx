import { useState, useEffect, useRef } from 'react';
import { formatTimeOnly } from '../lib/dates';
import { request } from '../lib/api';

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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request's answer is applied (older or post-unmount ones are dropped).
  const seq = useRef(0);

  useEffect(() => { loadEntries(); return () => { seq.current++; }; }, [filterType, filterAgent]);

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
      <div className="srow flex-wrap">
        <select aria-label="Filter by action" value={filterType} onChange={(e) => setFilterType(e.target.value as 'all' | 'read' | 'write')}
          className="finput field--select !w-auto">
          <option value="all">All actions</option>
          <option value="read">Reads only</option>
          <option value="write">Writes only</option>
        </select>
        {byAgent && (
          <input type="text" aria-label="Filter by agent" value={filterAgent} onChange={(e) => setFilterAgent(e.target.value)}
            placeholder="Filter by agent..." className="finput !w-auto flex-1 min-w-0" />
        )}
      </div>

      {loading ? (
        <p className="fhelp">Loading...</p>
      ) : error ? (
        <p className="note--bad">Could not load activity: {error}</p>
      ) : entries.length === 0 ? (
        <p className="fhelp">No activity yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-ui/55 border-b border-ui/[0.06]">
                {['Time', 'Agent', 'Action', 'Type', 'Details'].map((h) => (
                  <th key={h} className="text-left py-1.5 pr-2 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {entries.map(entry => (
                <tr key={entry.id} className="border-b border-ui/[0.06] align-top">
                  <td className="py-1.5 pr-2 text-ui/55">{formatTimeOnly(entry.createdAt)}</td>
                  <td className="py-1.5 pr-2 text-ui/70">{entry.agentName ?? entry.agentId.slice(0, 8)}</td>
                  <td className="py-1.5 pr-2 text-ui">{formatAction(entry.action)}</td>
                  <td className="py-1.5 pr-2">
                    <span className={`badge ${entry.actionType === 'write' ? 'badge--sensei' : 'text-ui/55'}`}>{entry.actionType}</span>
                    {!entry.success && <span className="badge text-cp-coral">failed</span>}
                  </td>
                  <td className="py-1.5 text-ui/70 break-all">{formatDetails(entry)}</td>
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
