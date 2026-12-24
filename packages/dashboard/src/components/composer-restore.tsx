import { useEffect, useRef } from 'react';
import { Button, Icon } from './ui';
import type { AttachmentInfo } from '../lib/api';
import { useAgentState } from '../hooks/useAgentScopedState';

// When the server refuses a message the chat hands it back here: the text goes back into the
// box and the already-uploaded attachments are held beside it for the next send. Anything the
// owner has typed or staged since is never overwritten.
export interface RefusedDraft {
  id: number;
  agentId: string;
  text: string;
  attachments?: AttachmentInfo[];
  /** Told whether the draft was put back (true) or the composer was busy and kept its own work. */
  done: (restored: boolean) => void;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

export function truncateName(name: string): string {
  return name.length > 26 ? `${name.slice(0, 24)}…` : name;
}

/** One file waiting to go with the message: what it is, and the way to take it out again. */
export function FileTag({ name, detail = name, preview, label, size, onRemove }: {
  name: string; detail?: string; preview?: string; label?: string; size?: string; onRemove: () => void;
}) {
  return (
    <span className="badge badge--own shrink-0 pr-0.5" data-tip={detail}>
      {preview ? <img src={preview} alt={name} className="w-6 h-6 round-s object-cover" /> : <Icon name="file" small />}
      {label && <span className="truncate">{label}</span>}
      {size && <span className="text-ink-4">{size}</span>}
      <Button kind="icon" small tip={`Remove ${name}`} onClick={onRemove} onPointerDown={(e) => e.preventDefault()}>
        <Icon name="x" small />
      </Button>
    </span>
  );
}

export function useRestoredDraft(
  agentId: string, refused: RefusedDraft | undefined, input: string, stagedCount: number, setInput: (v: string) => void,
) {
  const [kept, setKept] = useAgentState<AttachmentInfo[]>(agentId, [], true);
  const handled = useRef(0);
  useEffect(() => {
    if (!refused || refused.id === handled.current) return;
    handled.current = refused.id;
    const free = refused.agentId === agentId && input.trim() === '' && stagedCount === 0 && kept.length === 0;
    if (free) { setInput(refused.text); setKept(refused.attachments ?? []); }
    refused.done(free);
  }, [refused, agentId, input, stagedCount, kept.length, setInput, setKept]);
  const node = kept.length > 0 ? (
    <div className="composer__thumbs" aria-label="Attached files kept from the unsent message">
      {kept.map((a, i) => (
        <FileTag key={`kept-${i}`} name={a.filename} label={truncateName(a.filename)}
          onRemove={() => setKept((k) => k.filter((_, j) => j !== i))} />
      ))}
    </div>
  ) : null;
  return { kept, clearKept: () => setKept([]), node };
}
