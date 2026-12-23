import { useState, useEffect } from 'react';
import { request } from '../lib/api';
import { Select, Icon } from './ui';

interface TechniqueOption {
  id: string;
  name: string;
}

interface TechniqueSelectorProps {
  selected: string[];
  onChange: (techniques: string[]) => void;
  /**
   * The technique IDs this agent is GRANTED, when the caller knows them.
   * Equipping is a pre-load, not a grant: the server's renderer skips an
   * equipped-but-ungranted id, so a picker that still offers one offers something
   * that loads nothing. Omitted (the create-agent form has no agent to read a
   * grant from) means "no opinion" and the list is the full published set.
   */
  only?: string[];
}

export const TechniqueSelector = ({ selected, onChange, only }: TechniqueSelectorProps) => {
  const [techniques, setTechniques] = useState<TechniqueOption[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void request<Array<{ id: string; name: string }>>('/techniques?state=published').then((result) => {
      if (result.ok) setTechniques(result.data.map((t) => ({ id: t.id, name: t.name })));
      setLoading(false);
    });
  }, []);

  const grantable = only ? techniques.filter(t => only.includes(t.id)) : techniques;
  const available = grantable.filter(t => !selected.includes(t.id));
  const selectedTechniques = selected.map(id => grantable.find(t => t.id === id)).filter(Boolean) as TechniqueOption[];

  const handleAdd = (id: string) => {
    onChange([...selected, id]);
    setShowAdd(false);
  };

  const handleRemove = (id: string) => {
    onChange(selected.filter(s => s !== id));
  };

  if (loading) return <p className="t-desc text-ink-3">Loading techniques...</p>;
  if (grantable.length === 0) return null;

  return (
    <div className="space-y-1.5">
      {/* Selected techniques */}
      {selectedTechniques.map(t => (
        <div key={t.id} className="flex items-center justify-between px-3 py-1.5 well round-s">
          <div className="flex items-center gap-2 min-w-0">
            <Icon name="book" small />
            <span className="t-desc text-ink-2 min-w-0 break-words">{t.name}</span>
          </div>
          <button
            type="button"
            aria-label={`Remove ${t.name}`}
            onClick={() => handleRemove(t.id)}
            className="text-ink-3 hover:text-error-ink t-body shrink-0 ml-2 transition-colors"
          >
            &times;
          </button>
        </div>
      ))}

      {/* Add button / dropdown */}
      {showAdd ? (
        <div className="flex items-center gap-2">
          <Select defaultValue="" onChange={(e) => { if (e.target.value) handleAdd(e.target.value); }} aria-label="Technique" autoFocus className="flex-1">
            <option value="" disabled>Select a technique...</option>
            {available.map(t => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </Select>
          <button
            onClick={() => setShowAdd(false)}
            className="link t-desc shrink-0"
          >
            Cancel
          </button>
        </div>
      ) : (
        available.length > 0 && (
          <button
            onClick={() => setShowAdd(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 t-desc text-ink-3 hover:text-ink-2 hover:bg-tint round-s transition-colors"
          >
            <span className="t-body">+</span> Add technique
          </button>
        )
      )}

      {selected.length === 0 && !showAdd && (
        <p className="t-desc text-ink-3">None equipped. An equipped technique is loaded ahead of time.</p>
      )}
    </div>
  );
};
