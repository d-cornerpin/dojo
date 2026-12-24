import { useState } from 'react';
import * as api from '../lib/api';
import type { ImportedFact } from '@dojo/shared';
import { useToast } from '../hooks/useToast';
import { Button, Check, Dialog, Note } from './ui';

export const VaultImport = ({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) => {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [facts, setFacts] = useState<ImportedFact[] | null>(null);
  const [ticked, setTicked] = useState<boolean[]>([]);
  const toast = useToast();
  const chosen = facts?.filter((_, i) => ticked[i]).length ?? 0;

  const handleRead = async () => {
    setReading(true);
    setError(null);
    const res = await api.readImportedFacts(text);
    setReading(false);
    if (!res.ok) {
      setError(res.error || 'That text could not be read.');
      return;
    }
    setFacts(res.data.facts);
    setTicked(res.data.facts.map(() => true));
  };

  const handleSave = async () => {
    setError(null);
    setSaving(true);
    const res = await api.saveImportedFacts(facts?.filter((_, i) => ticked[i]) ?? []);
    setSaving(false);
    if (!res.ok) {
      setError(res.error || 'Those memories could not be saved.');
      return;
    }
    const { saved, skipped, known } = res.data;
    toast.success(`Saved ${saved} ${saved === 1 ? 'memory' : 'memories'}.`
      + (skipped > 0 ? ` ${skipped} ${skipped === 1 ? 'was' : 'were'} not saved: they looked like a password or key.` : '')
      + (known > 0 ? ` ${known} ${known === 1 ? 'was' : 'were'} already in your memories.` : ''));
    onSaved();
    onClose();
  };

  return (
    <Dialog title="Bring in memories" size="wide" locked={reading} closeOnBackdrop={false} onClose={onClose}>
      <p className="t-desc">
        {facts
          ? 'Untick anything you do not want kept.'
          : 'Paste what another assistant knew about you. Nothing is saved until you choose. Reading uses your main agent\'s model.'}
      </p>
      <div className="mt-4">
        {facts === null ? (
          <textarea
            value={text}
            onChange={(e) => { setText(e.target.value); setError(null); }}
            placeholder="Paste what another assistant knew..."
            aria-label="Pasted notes"
            className="w-full h-40 resize-y"
          />
        ) : facts.length === 0 ? (
          <p className="t-body text-ink-2">No facts found in that text.</p>
        ) : (
          <div className="flex flex-col max-h-72 overflow-y-auto break-words">
            {facts.map((fact, i) => (
              <Check key={i} label={fact.content} hint={fact.type} checked={ticked[i] ?? false}
                onChange={(v) => setTicked(ticked.map((on, at) => (at === i ? v : on)))} />
            ))}
          </div>
        )}
        {error && <Note kind="error" className="mt-2">Error: {error}</Note>}
      </div>
      <div className="flex items-center justify-end gap-2 mt-4">
        <Button kind="word" onClick={() => (facts === null ? onClose() : setFacts(null))}>
          {facts === null ? 'Cancel' : 'Back'}
        </Button>
        {facts?.length === 0 ? null : (
          <Button kind="main" busy={reading || saving} onClick={facts === null ? handleRead : handleSave} disabled={facts === null ? !text.trim() : chosen === 0}>
            {facts === null ? 'Read it' : `Save ${chosen} ${chosen === 1 ? 'memory' : 'memories'}`}
          </Button>
        )}
      </div>
    </Dialog>
  );
};
