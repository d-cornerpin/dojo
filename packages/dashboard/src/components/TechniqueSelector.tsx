import { request } from '../lib/api';
import { useGuardedLoad } from '../lib/load-guard';
import { Button, Icon, LoadFailed, Loading, Select } from './ui';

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
  const read = useGuardedLoad('/techniques?state=published', (path) => request<TechniqueOption[]>(path));
  const techniques = read.data ?? [];

  const grantable = only ? techniques.filter(t => only.includes(t.id)) : techniques;
  const available = grantable.filter(t => !selected.includes(t.id));
  const selectedTechniques = selected.map(id => grantable.find(t => t.id === id)).filter(Boolean) as TechniqueOption[];

  if (read.status === 'loading') return <Loading />;
  if (read.status === 'failed') return <LoadFailed what="the techniques" onRetry={read.reload} />;
  if (grantable.length === 0) return null;

  return (
    <div className="space-y-1.5">
      {selectedTechniques.map((t) => (
        <div key={t.id} className="flex items-center gap-2 pl-3 well">
          <span className="t-body flex-1 min-w-0 break-words">{t.name}</span>
          <Button kind="icon" tip={`Remove ${t.name}`} onClick={() => onChange(selected.filter((id) => id !== t.id))}><Icon name="x" small /></Button>
        </div>
      ))}
      {available.length > 0 && (
        <Select value="" onChange={(e) => onChange([...selected, e.target.value])} aria-label="Technique">
          <option value="" hidden>Add a technique...</option>
          {available.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
      )}
    </div>
  );
};
