import { useState } from 'react';
import * as api from '../lib/api';
import type { ImportedFact } from '@dojo/shared';
import { useToast } from '../hooks/useToast';
import { ModalShell } from './ModalShell';
import { TBADGE_BY_TYPE } from './VaultEntryCard';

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
    <ModalShell
      onClose={onClose}
      label="Bring in memories"
      backdropClassName="glass-modal-backdrop fixed inset-0 z-50 flex items-center justify-center"
      panelClassName="glass-modal rounded-2xl w-full max-w-lg mx-4"
      closeOnEscape={!reading}
      closeOnBackdrop={false}
    >
      <div className="px-5 py-4 border-b border-ui/[0.06]">
        <h3 className="text-sm font-medium text-ui">Bring in memories</h3>
        <p className="text-xs text-ui/40 mt-1">
          {facts
            ? 'Untick anything you do not want kept.'
            : 'Paste what another assistant knew about you. Nothing is saved until you choose. Reading uses your main agent\'s model.'}
        </p>
      </div>
      <div className="p-5">
        {facts === null ? (
          <textarea
            value={text}
            onChange={(e) => { setText(e.target.value); setError(null); }}
            placeholder="Paste what another assistant knew..."
            className="glass-textarea w-full h-40 font-mono resize-y"
          />
        ) : facts.length === 0 ? (
          <p className="text-sm text-ui/60">No facts found in that text.</p>
        ) : (
          <div className="flex flex-col gap-2 max-h-72 overflow-y-auto">
            {facts.map((fact, i) => (
              <div key={i} className="flex items-start gap-2">
                <span className={`tbadge ${TBADGE_BY_TYPE[fact.type] ?? 'tbadge--fact'}`}>{fact.type}</span>
                <label className="text-sm text-ui flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={ticked[i] ?? false}
                    onChange={(e) => setTicked(ticked.map((on, at) => (at === i ? e.target.checked : on)))}
                  />
                  <span>{fact.content}</span>
                </label>
              </div>
            ))}
          </div>
        )}
        {error && (
          <p role="alert" className="text-xs mt-2" style={{ color: 'var(--dojo3-rust)' }}>
            Error: {error}
          </p>
        )}
      </div>
      <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-ui/[0.06]">
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => (facts === null ? onClose() : setFacts(null))}
        >
          {facts === null ? 'Cancel' : 'Back'}
        </button>
        {facts?.length === 0 ? null : (
          <button
            type="button"
            className="btn btn--sm btn--primary"
            onClick={facts === null ? handleRead : handleSave}
            disabled={facts === null ? reading || !text.trim() : chosen === 0 || saving}
          >
            {facts === null ? (reading ? 'Reading...' : 'Read it') : `Save ${chosen} ${chosen === 1 ? 'memory' : 'memories'}`}
          </button>
        )}
      </div>
    </ModalShell>
  );
};
