import { useEffect, useState, type CSSProperties } from 'react';
import { getAgents } from '../lib/api';
import { isRestorable, type RememberedAgent } from '../lib/active-agent-memory';
import { resolveAgentHue } from '../lib/agent-hue';
import { usePhone } from '../hooks/useViewport';
import { useActiveAgent } from './ActiveAgentProvider';
import { useRightDock } from './RightDockProvider';
import { useTechniqueSession } from './TechniqueSessionProvider';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { Popup } from './ui/Popup';

function Roster({ anchor, close }: { anchor: HTMLElement; close: () => void }) {
  const { primaryId, primaryName, agentId, selectAgent } = useActiveAgent();
  const [list, setList] = useState<RememberedAgent[] | 'error'>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setList(undefined);
    void getAgents().then(result => {
      if (!current) return;
      setList(result.ok ? result.data.filter(a => a.id !== primaryId && isRestorable(a))
        .map(a => ({ id: a.id, name: a.name, hue: resolveAgentHue(a) })) : 'error');
    });
    return () => { current = false; };
  }, [attempt, primaryId]);

  const pick = (agent: RememberedAgent | null) => { close(); selectAgent(agent); };
  return (
    <Popup titled pending={!list} role="menu" label="Choose agent" anchor={anchor} onClose={close}>
      <button type="button" role="menuitemradio" aria-checked={agentId === primaryId} onClick={() => pick(null)}>
        <Icon name="person" /><span>{primaryName || 'Main agent'}</span>
        {agentId === primaryId && <Icon name="check" small />}
      </button>
      {!list ? <div className="popup__group t-desc" role="status">Loading agents…</div> : list === 'error' ? (
        <button type="button" role="menuitem" onClick={() => retry(n => n + 1)}>Could not load agents. Retry</button>
      ) : list.map(agent => (
        <button key={agent.id} type="button" role="menuitemradio" aria-checked={agent.id === agentId} onClick={() => pick(agent)}>
          <span className="agent-color" style={{ '--hue': agent.hue } as CSSProperties} />
          <span>{agent.name}</span>
          {agent.id === agentId && <Icon name="check" small />}
        </button>
      ))}
    </Popup>
  );
}

/** Brings a folded canvas back: on a phone from the header, elsewhere from beside the message box and an open page. */
export function RecallCanvas({ header = false }) {
  const phone = usePhone();
  const { dock, collapsed, reopen } = useRightDock();
  if (phone !== header || dock || !collapsed) return null;
  const title = collapsed.title ? 'Re-open canvas: ' + collapsed.title : 'Re-open canvas';
  return <Button kind="icon" className="recall" tip={title} onClick={reopen}><Icon name="canvas" /></Button>;
}

export function RoomTools() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { agentName } = useActiveAgent();
  const { active } = useTechniqueSession();
  if (active) return null;
  return (
    <div className="room-tools">
      <Button className="agent-chip" aria-label={`Agent: ${agentName || 'Main agent'}, choose agent`} tip={agentName || 'Choose agent'} aria-haspopup="menu" aria-expanded={!!anchor}
        onClick={e => setAnchor(anchor ? null : e.currentTarget)}>
        <Icon name="person" /><span className="truncate">{agentName || 'Main agent'}</span><Icon name="down" small />
      </Button>
      {anchor && <Roster anchor={anchor} close={() => setAnchor(null)} />}
      <RecallCanvas />
    </div>
  );
}
