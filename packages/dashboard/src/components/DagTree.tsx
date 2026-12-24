import { useState, useMemo } from 'react';
import type { Summary } from '@dojo/shared';
import { parseUtc } from '../lib/dates';
import { Button, Icon, Pick } from './ui';

interface DagLink {
  summaryId: string;
  parentIds: string[];
}

interface DagTreeProps {
  summaries: Summary[];
  links: DagLink[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

const formatTimeRange = (earliest: string, latest: string): string => {
  // `summaries.earliest_at`/`latest_at` carry the message store's Z-less UTC text
  // (`memory/store.ts:createdAtText`), so they must be parsed as UTC.
  const e = parseUtc(earliest);
  const l = parseUtc(latest);
  if (!e || !l) return '';
  const fmt = (d: Date) =>
    d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (fmt(e) === fmt(l)) return fmt(e);
  return `${fmt(e)} - ${fmt(l)}`;
};

interface TreeNodeProps {
  summary: Summary;
  childrenMap: Map<string, Summary[]>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

const TreeNode = ({ summary, childrenMap, selectedId, onSelect }: TreeNodeProps) => {
  const [expanded, setExpanded] = useState(false);
  const children = childrenMap.get(summary.id) ?? [];
  const hasChildren = children.length > 0;
  const snippet = summary.content.length > 50
    ? summary.content.slice(0, 50) + '...'
    : summary.content;

  return (
    <div>
      <div className="dag-row flex items-start gap-1">
        <Button kind="icon" small tip={expanded ? 'Collapse' : 'Expand'} aria-expanded={expanded}
          className={`mt-1 ${hasChildren ? '' : 'invisible'}`} onClick={() => setExpanded(!expanded)}>
          {hasChildren && <Icon name={expanded ? 'down' : 'right'} small />}
        </Button>

        <Pick className="flex-1" on={selectedId === summary.id} onClick={() => onSelect(summary.id)}>
          <span className="flex items-center gap-2">
            <span className="badge flex-shrink-0" data-tip={`Depth ${summary.depth}`}>d{summary.depth}</span>
            <span className="t-desc text-ink-2 truncate" data-tip={snippet}>{snippet}</span>
          </span>
          <span className="flex flex-wrap gap-3 mt-0.5 t-desc text-ink-3">
            <span>{formatTimeRange(summary.earliestAt, summary.latestAt)}</span>
            {summary.depth === 0 && <span>{summary.descendantCount} messages</span>}
          </span>
        </Pick>
      </div>

      {/* Children */}
      {expanded && children.length > 0 && (
        <div className="pl-4">
          {children.map((child) => (
            <TreeNode
              key={child.id}
              summary={child}
              childrenMap={childrenMap}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export const DagTree = ({ summaries, links, selectedId, onSelect }: DagTreeProps) => {
  const { roots, childrenMap } = useMemo(() => {
    // A link row says: `summaryId` is a condensed summary, `parentIds` are the
    // older summaries it was condensed FROM. So the condensed summary is the
    // tree parent and each source is its child.
    const cMap = new Map<string, Summary[]>();
    const summaryMap = new Map<string, Summary>();
    summaries.forEach((s) => summaryMap.set(s.id, s));

    const isSource = new Set<string>();
    links.forEach((link) => {
      if (!summaryMap.has(link.summaryId)) return;
      link.parentIds.forEach((sourceId) => {
        const source = summaryMap.get(sourceId);
        if (!source) return;
        if (!cMap.has(link.summaryId)) cMap.set(link.summaryId, []);
        cMap.get(link.summaryId)!.push(source);
        isSource.add(sourceId);
      });
    });
    cMap.forEach((kids) => kids.sort((a, b) => a.earliestAt.localeCompare(b.earliestAt)));

    // Roots are summaries nobody was condensed from: highest depth first.
    const rootNodes = summaries
      .filter((s) => !isSource.has(s.id))
      .sort((a, b) => b.depth - a.depth || b.createdAt.localeCompare(a.createdAt));

    return { roots: rootNodes, childrenMap: cMap };
  }, [summaries, links]);

  if (summaries.length === 0) {
    return (
      <p className="p-4 text-center t-desc">No summaries yet. They appear as conversations grow long.</p>
    );
  }

  return (
    <div className="space-y-0.5">
      {roots.map((root) => (
        <TreeNode
          key={root.id}
          summary={root}
          childrenMap={childrenMap}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
};
