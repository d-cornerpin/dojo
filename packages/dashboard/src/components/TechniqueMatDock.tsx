import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTechniqueSession, type CanvasState } from './TechniqueSessionProvider';
import { useRightDock } from './RightDockProvider';
import { isEnterNotComposing } from '../lib/enter-key';
import { Button, Field, Note, Icon } from './ui';

/*
 * The Technique Mat, rendered inside the right dock while a technique-build
 * session is active. It reads the canvas + handlers from the session provider,
 * so trainer edits (via tools) and the user's manual edits stay in sync. UI
 * ported from the old TechniqueBuilder's inline Mat; only the data source
 * (props -> context) and the close affordance changed.
 */
export function TechniqueMatDock() {
  const { canvas, handleCanvasChange, saveTechnique, saving, error } = useTechniqueSession();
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

  const handleFileUpload = (files: File[]) => {
    const readers = files.map((file) => new Promise<{ path: string; content: string }>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ path: file.name, content: reader.result as string });
      reader.onerror = () => resolve({ path: file.name, content: `(failed to read ${file.name})` });
      reader.readAsText(file);
    }));
    Promise.all(readers).then((newFiles) => {
      const existingPaths = new Set(newFiles.map((f) => f.path));
      const kept = canvas.files.filter((f) => !existingPaths.has(f.path));
      onChange({ files: [...kept, ...newFiles] });
    });
  };

  const closeMat = () => {
    close();
    navigate('/techniques');
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="shrink-0 px-4 py-3 border-b border-hair">
        <div className="flex items-center justify-between gap-2">
          <h2 className="t-title">Technique Mat</h2>
          <div className="flex items-center gap-2">
            <span className="badge badge--warn">Draft</span>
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
                <Button kind="icon" small tip={`Remove ${f.path}`} onClick={() => onChange({ files: canvas.files.filter((_, idx) => idx !== i) })}>
                  <Icon name="x" small />
                </Button>
              </div>
            ))}

            <label
              className="empty mt-2 cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-focus"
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
      <div className="shrink-0 p-4 border-t border-hair flex gap-2">
        <Button busy={saving} onClick={() => saveTechnique(false)} disabled={saving || !canvas.displayName.trim()} className="flex-1">Save draft</Button>
        <Button kind="main" busy={saving} onClick={() => saveTechnique(true)} disabled={saving || !canPublish} className="flex-1">Publish</Button>
      </div>
    </div>
  );
}
