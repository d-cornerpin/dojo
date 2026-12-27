import { useEffect } from 'react';
import { Button, Icon } from './ui';
import type { AttachmentInfo } from '../lib/api';
import { useAgentState } from '../hooks/useAgentScopedState';
import type { ReplyReference } from '@dojo/shared';
import { useActiveAgent } from './ActiveAgentProvider';

// The messages the server refused wait in the chat until their agent is on screen: the text then
// goes back into the box, above anything typed since, and the already-uploaded attachments are
// held beside it for the next send.
export interface RefusedDraft {
  agentId: string;
  text: string;
  attachments?: AttachmentInfo[];
  reply?: ReplyReference;
}

/** The words sent for a message that is only files: they are not his, so they never go back into the box. */
export const FILES_ONLY = '(attached files)';

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function truncateName(name: string): string {
  return name.length > 26 ? `${name.slice(0, 24)}…` : name;
}

/** One file waiting to go with the message: what it is, and the way to take it out again. */
export function FileTag({ name, detail = name, preview, label, size, onRemove }: {
  name: string; detail?: string; preview?: string; label?: string; size?: string;
  /** Absent while the file is on its way out: there is no taking it back then. */
  onRemove?: () => void;
}) {
  return (
    <span className="badge badge--own shrink-0 pr-0.5" data-tip={detail}>
      {preview ? <img src={preview} alt={name} className="w-6 h-6 round-s object-cover" /> : <Icon name="file" small />}
      {label && <span className="truncate">{label}</span>}
      {size && <span className="text-ink-4">{size}</span>}
      {onRemove && (
        <Button kind="icon" small tip={`Remove ${name}`} onClick={onRemove} onPointerDown={(e) => e.preventDefault()}>
          <Icon name="x" small />
        </Button>
      )}
    </span>
  );
}

export function useRestoredDraft(
  agentId: string, refused: RefusedDraft[], onRestored: (back: RefusedDraft[]) => void,
  input: string, uploading: boolean, setInput: (v: string) => void,
) {
  const [kept, setKept] = useAgentState<AttachmentInfo[]>(agentId, [], true);
  const { replies, setReply } = useActiveAgent();
  useEffect(() => {
    // An upload under way ends by emptying the box, so the refused words wait for it.
    const back = uploading ? [] : refused.filter((r) => r.agentId === agentId);
    if (back.length === 0) return;
    // Plain values, never updaters: an effect run twice must not put the words in twice.
    setInput([...back.map((r) => (r.text === FILES_ONLY ? '' : r.text)), input].filter((t) => t.trim()).join('\n\n'));
    setKept([...back.flatMap((r) => r.attachments ?? []), ...kept]);
    // The refused words take their reference back, unless another has been picked since.
    const reply = back.find((r) => r.reply)?.reply;
    if (reply && !replies?.[agentId]) setReply(agentId, reply);
    onRestored(back);
  }, [refused, onRestored, agentId, input, kept, uploading, setInput, setKept, replies, setReply]);
  const node = kept.length > 0 ? (
    <div className="composer__thumbs" aria-label="Attached files kept from the unsent message">
      {kept.map((a, i) => (
        <FileTag key={`kept-${i}`} name={a.filename} label={truncateName(a.filename)}
          onRemove={uploading ? undefined : () => setKept((k) => k.filter((_, j) => j !== i))} />
      ))}
    </div>
  ) : null;
  return { kept, drop: (sent: AttachmentInfo[]) => setKept((k) => k.filter((a) => !sent.includes(a))), node };
}
