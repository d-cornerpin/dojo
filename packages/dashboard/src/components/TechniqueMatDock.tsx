import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTechniqueSession, type CanvasState, type MatFile } from './TechniqueSessionProvider';
import { needsReview, stateBadge } from './TechniqueCard';
import { useRightDock } from './RightDockProvider';
import { isEnterNotComposing } from '../lib/enter-key';
import { Button, Field, Note, Icon } from './ui';

// The file's text, or null when it cannot be read as text (a text reader would corrupt it).
const readText = (file: File) => new Promise<string | null>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(reader.result as ArrayBuffer);
      resolve(text.includes('\0') ? null : text);
    } catch { resolve(null); }
  };
  reader.onerror = () => resolve(null);
  reader.readAsArrayBuffer(file);
});

/*
 * The Technique Mat, rendered inside the right dock while a technique-build
 * session is active. It reads the canvas + handlers from the session provider,
 * so trainer edits (via tools) and the user's manual edits stay in sync.
 */
export function TechniqueMatDock() {
  const { canvas, handleCanvasChange, saveTechnique, saving, unread, error, setError, clear } = useTechniqueSession();
  const { close } = useRightDock();
  const navigate = useNavigate();
  const [tagInput, setTagInput] = useState('');

  const onChange = (updates: Partial<CanvasState>) => handleCanvasChange(updates);

  const addTag = () => {
    const tag = tagInput.trim().toLowerCase();
    if (tag && !canvas.tags.includes(tag)) onChange({ tags: [...canvas.tags, tag] });
    setTagInput('');
  };
  const removeTag = (tag: string) => onChange({ tags: canvas.tags.filter((t) => t !== tag) });

  const canPublish = canvas.displayName.trim() && canvas.description.trim() && canvas.instructions.trim();

  const published = canvas.state === 'published';
  const stored = { ...canvas, state: canvas.state ?? 'draft' };
  const badge = stateBadge[stored.state];

  const handleFileUpload = async (files: File[]) => {
    const read = await Promise.all(files.map(async (file) => ({ path: file.name, content: await readText(file) })));
    const refused = read.filter((f) => f.content === null).map((f) => f.path);
    if (refused.length > 0) setError(`Not added, the Mat takes only files it can read as text: ${refused.join(', ')}`);
    const added: MatFile[] = read.flatMap(({ path, content }) => {
      if (content === null) return [];
      const old = canvas.files.find((f) => f.path === path);
      return [{ path, content, added: true, was: old?.added ? old.was : old }];
    });
    const replaced = new Set(added.map((f) => f.path));
    onChange({ files: [...canvas.files.filter((f) => !replaced.has(f.path)), ...added] });
  };

  const closeMat = () => {
    close();
    navigate('/techniques');
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="shrink-0 px-4 py-2 border-b border-hair">
        <div className="flex items-center justify-between gap-2">
          <h2 className="t-title">Technique Mat</h2>
          <div className="flex items-center gap-2">
            {canvas.state === undefined && !unread && (
              <Button kind="word" small onClick={() => { clear(); setTagInput(''); }}>Clear</Button>
            )}
            <span className={`badge ${badge?.cls ?? ''}`}>{needsReview(stored) ? 'Learned draft' : badge?.label ?? canvas.state}</span>
            <Button kind="icon" tip="Close" aria-label="Close technique mat" onClick={closeMat}>
              <Icon name="x" />
            </Button>
          </div>
        </div>
      </div>

      {error && (
        <Note kind="error" className="shrink-0 mx-4 mt-3 mb-3">
          {error}
        </Note>
      )}

      {/* Fields */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <Field label="Name">
          <input
            value={canvas.displayName}
            onChange={(e) => onChange({ displayName: e.target.value })}
            placeholder="e.g. Git Branch Cleanup"
          />
        </Field>

        <Field label="Folder name">
          <input
            value={canvas.name}
            readOnly={canvas.state !== undefined}
            onChange={(e) => onChange({ name: e.target.value })}
            placeholder="e.g. git-branch-cleanup"
          />
        </Field>

        <Field label="Description">
          <textarea
            value={canvas.description}
            onChange={(e) => onChange({ description: e.target.value })}
            placeholder="What does this technique do?"
            rows={3}
          />
        </Field>

        <div>
          <label className="t-field block mb-1.5">Tags</label>
          <div className="flex flex-wrap gap-1.5 mb-2">
            {canvas.tags.map((tag) => (
              <span key={tag} className="badge badge--own pr-0.5">
                {tag}
                <Button kind="icon" small tip={`Remove tag ${tag}`} onClick={() => removeTag(tag)}><Icon name="x" small /></Button>
              </span>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => isEnterNotComposing(e) && (e.preventDefault(), addTag())}
              placeholder="Add tag..."
              aria-label="Add tag"
              className="flex-1 min-w-0"
            />
            <Button small onClick={addTag}>Add</Button>
          </div>
        </div>

        <Field label="Instructions">
          <textarea
            value={canvas.instructions}
            onChange={(e) => onChange({ instructions: e.target.value })}
            placeholder="# Technique Name&#10;&#10;## Purpose&#10;&#10;## Steps&#10;&#10;1. ..."
            className="min-h-[280px]"
            rows={14}
          />
        </Field>

        <div>
          <label className="t-field block mb-1.5">Supporting files ({canvas.files.length})</label>
          <div>
            {canvas.files.map((f, i) => (
              <div key={i} className="row flex items-center gap-2 py-1">
                <Icon name="file" small />
                <span className="t-value min-w-0 flex-1 break-all">{f.path}</span>
                {f.added && (
                  <Button kind="icon" small tip={`Remove ${f.path}`} onClick={() => onChange({ files: canvas.files.flatMap((x, idx) => idx !== i ? [x] : x.was ? [x.was] : []) })}>
                    <Icon name="x" small />
                  </Button>
                )}
              </div>
            ))}

            <label
              className="empty mt-2 cursor-pointer"
              onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('is-over'); }}
              onDragLeave={(e) => { e.currentTarget.classList.remove('is-over'); }}
              onDrop={(e) => {
                e.preventDefault();
                e.currentTarget.classList.remove('is-over');
                handleFileUpload(Array.from(e.dataTransfer.files));
              }}
            >
              <input
                type="file"
                multiple
                className="sr-only"
                onChange={(e) => {
                  if (e.target.files) handleFileUpload(Array.from(e.target.files));
                  e.target.value = '';
                }}
              />
              Drop files here or click to upload
            </label>
          </div>
        </div>
      </div>

      {/* Actions */}
      <div className="shrink-0 px-4 py-3 border-t border-hair flex gap-2">
        <Button kind={published ? 'main' : undefined} busy={saving} onClick={() => saveTechnique(false)} disabled={saving || unread || !canvas.displayName.trim()} className="flex-1">{published ? 'Save' : 'Save draft'}</Button>
        {!published && <Button kind="main" busy={saving} onClick={() => saveTechnique(true)} disabled={saving || unread || !canPublish} className="flex-1">Publish</Button>}
      </div>
    </div>
  );
}
