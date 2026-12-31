import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatRelative } from '../lib/dates';
import { useToast } from '../hooks/useToast';
import { requestRaw } from '../lib/api';
import { downloadFilename, saveBlobAs } from '../lib/save-file';
import { Button, Icon, Note, Switch } from './ui';

/** A saved technique as the list and its page read it. */
export interface TechniqueData {
  id: string;
  name: string;
  description: string | null;
  state: string;
  tags: string[];
  authorAgentName: string | null;
  /** The nightly batch the Dojo drafted it from. */
  learnedFrom?: string | null;
  enabled: boolean;
  usageCount: number;
  lastUsedAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  version: number;
  importedFrom: string | null;
  pinned: boolean;
}

// Which badge each state wears.
export const stateBadge: Record<string, { cls: string; label: string }> = {
  published: { cls: 'badge--good', label: 'Published' },
  draft: { cls: 'badge--warn', label: 'Draft' },
  review: { cls: '', label: 'Review' },
  disabled: { cls: '', label: 'Disabled' },
  archived: { cls: '', label: 'Put away' },
  needs_setup: { cls: 'badge--warn', label: 'Needs setup' },
};

/** Drafted by the Dojo from past work and not yet judged by the owner. */
export const needsReview = (t: { state: string; learnedFrom?: string | null }) => !!t.learnedFrom && (t.state === 'draft' || t.state === 'review');

export const badgeOf = (t: { state: string; learnedFrom?: string | null }) =>
  needsReview(t) ? { cls: 'badge--warn', label: 'Needs review' } : stateBadge[t.state] ?? stateBadge.draft;

const listed = (paths: string[]) => paths.slice(0, 5).join(', ') + (paths.length > 5 ? ` and ${paths.length - 5} more` : '');

/** The toast line for links the export left out of the package. */
export function skippedLinksMessage(paths: string[]): string {
  return `Exported. ${paths.length} link${paths.length === 1 ? ' was' : 's were'} left out (links are never followed): ${listed(paths)}.`;
}

/** The paths an export header names; an absent or malformed header names none, and the zip is still delivered. */
function pathsIn(header: string | null): string[] {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(header ?? ''), ch => ch.charCodeAt(0))));
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : [];
  } catch { return []; }
}

async function exportTechniqueToBrowser(id: string): Promise<{ missingFiles: string[]; skippedLinks: string[] }> {
  // `requestRaw`, not `request`: the answer is a zip, and response headers name what was left out of it.
  const sent = await requestRaw(`/techniques/${id}/export`, { method: 'POST' });
  if (!sent.ok) throw new Error(sent.error);
  const res = sent.response;

  if (!res.ok) {
    let message = `Export failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch { /* response wasn't JSON */ }
    throw new Error(message);
  }

  const blob = await res.blob();
  saveBlobAs(blob, downloadFilename(res, `${id}.dojo.zip`));

  return {
    missingFiles: pathsIn(res.headers.get('X-Dojo-Export-Missing-Files')),
    skippedLinks: pathsIn(res.headers.get('X-Dojo-Export-Skipped-Links')),
  };
}

export const TechniqueCard = ({
  technique,
  attention,
  onChange,
}: {
  technique: TechniqueData;
  /** Why the owner may want to look at it again. */
  attention?: string;
  onChange?: (id: string, patch: { enabled?: boolean; pinned?: boolean }) => void;
}) => {
  const navigate = useNavigate();
  const toast = useToast();
  const badge = badgeOf(technique);
  const [sharing, setSharing] = useState(false);

  const handleShare = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (sharing) return;
    setSharing(true);
    try {
      const { missingFiles, skippedLinks } = await exportTechniqueToBrowser(technique.id);
      if (skippedLinks.length > 0) toast.warning(skippedLinksMessage(skippedLinks));
      if (missingFiles.length > 0) toast.warning(`Exported without files that are not in the technique's folder: ${listed(missingFiles)}. To include them, put them there and share again.`);
    } catch (err) {
      // Hard failures (technique not found, IO error, etc.) get an error toast.
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSharing(false);
    }
  };

  const uses = `${technique.usageCount} use${technique.usageCount !== 1 ? 's' : ''}`;
  const age = technique.lastUsedAt
    ? formatRelative(technique.lastUsedAt)
    : `unused since ${technique.state === 'published' ? 'published' : 'made'} ${formatRelative(technique.publishedAt ?? technique.createdAt)}`;
  const overflow = technique.tags.length - 4;

  return (
    <article
      onClick={() => navigate(`/techniques/${technique.id}`)}
      className="card cursor-pointer flex flex-col gap-2"
    >
      <div className="flex items-start gap-2">
        <button type="button" className="t-title flex-1 min-w-0 text-left break-words">{technique.name}</button>
        {onChange && technique.state === 'published' && (
          <Switch label="Enabled" tip={technique.enabled ? 'Enabled' : 'Not enabled'} on={technique.enabled} onChange={(on) => onChange(technique.id, { enabled: on })} />
        )}
      </div>

      <div className="t-desc break-words">{technique.description ?? 'No description'}</div>
      {attention && <Note kind="warn">{attention}</Note>}

      <div className="flex flex-wrap gap-1.5">
        <span className={`badge ${badge.cls}`}>{badge.label}</span>
        {technique.learnedFrom && <span className="badge">Learned</span>}
        {technique.importedFrom && <span className="badge">Imported</span>}
        {technique.tags.slice(0, 4).map((tag) => (
          <span key={tag} className="badge badge--own">{tag}</span>
        ))}
        {overflow > 0 && <span className="badge">+{overflow}</span>}
      </div>

      <div className="flex items-center gap-2">
        <div className="t-desc flex-1 min-w-0">{technique.authorAgentName ?? 'Unknown'} &middot; {uses} &middot; {age} &middot; v{technique.version}</div>
        {onChange && (
          <Button
            kind="icon" small aria-label="Pinned" aria-pressed={technique.pinned} tip={technique.pinned ? 'Unpin' : 'Pin'}
            onClick={(e) => { e.stopPropagation(); onChange(technique.id, { pinned: !technique.pinned }); }}
          >
            <Icon name="pin" solid={technique.pinned} className={technique.pinned ? 'text-accent' : ''} />
          </Button>
        )}
        <Button kind="icon" small busy={sharing} tip="Share (downloads a .dojo.zip file)" aria-label="Share technique" onClick={handleShare}><Icon name="share" /></Button>
      </div>
    </article>
  );
};
