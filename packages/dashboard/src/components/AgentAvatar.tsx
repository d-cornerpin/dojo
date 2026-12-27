import { useRef, useState, type CSSProperties } from 'react';
import type { AgentDetail } from '@dojo/shared';
import * as api from '../lib/api';
import { ORB_PALETTE } from '../lib/agent-hue';
import { useToast } from '../hooks/useToast';
import { useActiveAgent } from './ActiveAgentProvider';
import { Popup } from './ui/Popup';

// The six faces an agent's card may show; anything else stored as config.face falls back to the letter.
const FACES = ['🙂', '😌', '😄', '😉', '🧐', '😴'];
const storedFace = (v: unknown): string | null => (typeof v === 'string' && FACES.includes(v) ? v : null);

/** An agent's picture: its letter or face on its hue. Where it can be picked, a click offers the hues (not for the
 *  main agent, who wears the theme's), the letter and the faces. */
export const AgentAvatar = ({ agent, hue, onHue, hasOwnHue, canPick }: {
  agent: AgentDetail; hue: number; onHue: (hue: number) => void; hasOwnHue: boolean; canPick: boolean;
}) => {
  const toast = useToast();
  const { selectAgent, agentId: activeAgentId } = useActiveAgent();
  const [picking, setPicking] = useState(false);
  // undefined = the stored face; null = the letter.
  const [pickedFace, setPickedFace] = useState<string | null>();
  const button = useRef<HTMLButtonElement>(null);
  const letter = ([...agent.name][0] ?? '').toUpperCase();
  const face = pickedFace === undefined ? storedFace(agent.config?.face) : pickedFace;

  // The active agent's orb wears the same hue as its picture.
  const showHue = (h: number) => {
    onHue(h);
    if (activeAgentId === agent.id) selectAgent({ id: agent.id, name: agent.name, hue: h });
  };
  /** Shown at once, saved, and taken back with the reason when the server refuses. */
  const save = async (config: { orbHue: number } | { face: string | null }, takeBack: () => void) => {
    setPicking(false);
    const res = await api.updateAgentConfig(agent.id, { config });
    if (!res.ok) { takeBack(); toast.error(res.error ?? 'The picture could not be saved.'); }
  };
  const pickHue = (h: number) => { showHue(h); void save({ orbHue: h }, () => showHue(hue)); };
  // The letter is saved as null: the stored settings are merged, so a missing key would keep the old face.
  const pickFace = (next: string | null) => { setPickedFace(next); void save({ face: next }, () => setPickedFace(face)); };

  if (!canPick) return <span className="agent-card__avatar">{face ?? letter}</span>;
  return (
    <>
      <button ref={button} type="button" className="agent-card__avatar" data-tip={hasOwnHue ? 'Change color or face' : 'Change face'}
        aria-label={`Change ${agent.name}'s picture`} aria-haspopup="menu" aria-expanded={picking} onClick={(e) => { e.stopPropagation(); setPicking(!picking); }}>
        {face ?? letter}
      </button>
      {picking && (
        <Popup anchor={button.current!} role="menu" label="Picture" onClose={() => setPicking(false)}>
          <div className="swatches" style={{ '--h': hue } as CSSProperties}>
            {hasOwnHue && ORB_PALETTE.map((c) => (
              <button key={c.hue} type="button" role="menuitemradio" aria-checked={Math.round(hue) === c.hue} aria-label={c.name} data-tip={c.name}
                style={{ '--h': c.hue } as CSSProperties} onClick={() => pickHue(c.hue)} />
            ))}
            {[null, ...FACES].map((f) => (
              <button key={f ?? letter} type="button" role="menuitemradio" aria-checked={face === f} aria-label={f ? `Face ${f}` : 'Letter'} onClick={() => pickFace(f)}>{f ?? letter}</button>
            ))}
          </div>
        </Popup>
      )}
    </>
  );
};
