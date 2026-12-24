import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatRelative } from '../lib/dates';
import { useToast } from '../hooks/useToast';
import { requestRaw } from '../lib/api';
import { downloadFilename, saveBlobAs } from '../lib/save-file';
import { Button, Icon, Switch } from './ui';

interface TechniqueData {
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
  disabled: { cls: 'badge--error', label: 'Disabled' },
  archived: { cls: '', label: 'Archived' },
  needs_setup: { cls: 'badge--warn', label: 'Needs setup' },
};

interface ExportResolution {
  ref: string;
  source: string;
  action: 'bundled' | 'declared_as_manual_step';
  detail: string;
}

/** The toast line for links the export left out of the package. */
export function skippedLinksMessage(paths: string[]): string {
  const shown = paths.slice(0, 5).join(', ');
  const more = paths.length > 5 ? ` and ${paths.length - 5} more` : '';
  return `Exported. ${paths.length} link${paths.length === 1 ? ' was' : 's were'} left out (links are never followed): ${shown}${more}.`;
}

async function exportTechniqueToBrowser(id: string): Promise<{ resolutions: ExportResolution[]; skippedLinks: string[] }> {
  // `requestRaw`, not `request`: this call's answer is a zip plus two RESPONSE
  // HEADERS (`X-Dojo-Export-Resolutions`, `Content-Disposition`) that no JSON envelope carries.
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

  // Pick up the auto-resolver's log before consuming the body. Server
  // base64-encodes the JSON to keep the header value ASCII-safe (some
  // detail strings contain non-Latin characters like the file-path
  // arrows used in stub messages).
  let resolutions: ExportResolution[] = [];
  const resolutionsHeader = res.headers.get('X-Dojo-Export-Resolutions');
  if (resolutionsHeader) {
    try {
      const json = atob(resolutionsHeader);
      const parsed = JSON.parse(json);
      if (Array.isArray(parsed)) resolutions = parsed as ExportResolution[];
    } catch { /* malformed header: ignore, still deliver the zip */ }
  }

  // Links inside the technique folder are never followed into the package; the server names them.
  let skippedLinks: string[] = [];
  const skippedHeader = res.headers.get('X-Dojo-Export-Skipped-Links');
  if (skippedHeader) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(skippedHeader), ch => ch.charCodeAt(0))));
      if (Array.isArray(parsed)) skippedLinks = parsed.filter((p): p is string => typeof p === 'string');
    } catch { /* malformed header: still deliver the zip */ }
  }

  const blob = await res.blob();
  saveBlobAs(blob, downloadFilename(res, `${id}.dojo.zip`));

  return { resolutions, skippedLinks };
}

export const TechniqueCard = ({
  technique,
  onChange,
}: {
  technique: TechniqueData;
  onChange?: (id: string, patch: { enabled?: boolean; pinned?: boolean }) => void;
}) => {
  const navigate = useNavigate();
  const toast = useToast();
  const badge = stateBadge[technique.state] ?? stateBadge.draft;
  const [sharing, setSharing] = useState(false);

  const handleShare = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (sharing) return;
    setSharing(true);
    try {
      const { resolutions, skippedLinks } = await exportTechniqueToBrowser(technique.id);
      if (skippedLinks.length > 0) toast.warning(skippedLinksMessage(skippedLinks));
      // Auto-resolver ran when TECHNIQUE.md referenced files we
      // couldn't drop straight into the zip. Summarize: how many got
      // bundled (we found the file and shipped it) vs how many got
      // added as manual_steps (couldn't fetch; receiver's user
      // supplies). Non-blocking toast; the zip already downloaded.
      if (resolutions.length > 0) {
        const bundled = resolutions.filter(r => r.action === 'bundled').length;
        const manual = resolutions.filter(r => r.action === 'declared_as_manual_step').length;
        const parts: string[] = [];
        if (bundled > 0) parts.push(`${bundled} file${bundled === 1 ? '' : 's'} included`);
        if (manual > 0) parts.push(`${manual} manual setup step${manual === 1 ? '' : 's'}`);
        const summary = `Exported with ${parts.join(' and ')}.`;
        if (manual > 0) toast.warning(summary);
        else toast.info(summary);
      }
    } catch (err) {
      // Hard failures (technique not found, IO error, etc.) get an error toast.
      // Validator refusals never throw: they are auto-resolved server-side.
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

      <div className="flex flex-wrap gap-1.5">
        <span className={`badge ${badge.cls}`}>{badge.label}</span>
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
