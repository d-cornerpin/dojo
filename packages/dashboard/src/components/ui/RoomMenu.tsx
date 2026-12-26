import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { isTab } from '../../lib/settings-tabs';
import { restoreSlots, visitSlot } from '../../lib/shortcuts';
import { useShade } from '../../hooks/useShade';
import { useActivity } from '../ActivityProvider';
import { Button } from './Button';
import { Count, NewDot } from './Count';
import { useHeaderFit } from './useHeaderFit';
import { Icon } from './Icon';

const sections = [
  { label: 'Activity', path: '/activity', icon: 'history' },
  { label: 'Agents', path: '/agents', icon: 'person' },
  { label: 'Vault', path: '/memory', icon: 'book' },
  { label: 'Techniques', path: '/techniques', icon: 'star' },
  { label: 'Tracker', path: '/tracker', icon: 'list' },
  { label: 'Files', path: '/files', icon: 'file' },
  { label: 'Ledger', path: '/costs', icon: 'ledger' },
  { label: 'Vitals', path: '/health', icon: 'vitals' },
  { label: 'Settings', path: '/settings', icon: 'tune' },
] as const;
const items = [...sections, { label: 'Wordy', path: null, icon: 'chat' }, { label: 'Reset', path: null, icon: 'refresh' }] as const;
// Activity stands beside Chat for good, so it never takes a recent slot.
const paths = sections.map(s => s.path).filter(path => path !== '/activity');
const key = 'dojo:recent:v1';

function recent() {
  try { return restoreSlots(sessionStorage.getItem(key), paths); } catch { return []; }
}

function useSection() {
  const { pathname } = useLocation();
  const part = pathname === '/interagent' ? '/agents' : '/' + pathname.split('/')[1];
  return sections.find(s => s.path === part);
}

type Navigation = { visit: (path: string) => void; expanded: boolean };

function Recents({ visit }: Pick<Navigation, 'visit'>) {
  const section = useSection();
  const { search } = useLocation();
  const [slots, setSlots] = useState(recent);
  const { unread } = useActivity();
  const row = useHeaderFit();
  const settings = useRef('/settings');
  useEffect(() => {
    if (!section) return;
    const tab = new URLSearchParams(search).get('tab');
    if (section.path === '/settings') settings.current = isTab(tab) ? '/settings?tab=' + tab : '/settings';
    setSlots(prev => visitSlot(prev, section.path, paths));
  }, [section, search]);
  useEffect(() => {
    try { sessionStorage.setItem(key, JSON.stringify(slots)); } catch { /* Optional tab storage. */ }
  }, [slots]);
  return (
    <nav ref={row} className="room-recent" aria-label="Recent sections">
      <Button kind="word" aria-current={!section ? 'page' : undefined} onClick={() => visit('/')}>Chat</Button>
      <Button kind="word" aria-current={section?.path === '/activity' ? 'page' : undefined}
        onClick={() => visit('/activity')}>Activity<Count n={unread} /></Button>
      {slots.map(({ id, seen }) => (
        <Button kind="word" key={id} data-seen={seen} aria-current={id === section?.path ? 'page' : undefined}
          onClick={() => visit(id === '/settings' ? settings.current : id)}>
          {sections.find(s => s.path === id)?.label}
        </Button>
      ))}
    </nav>
  );
}

export function RoomHeader({ visit, expanded, toggle, leave, label, children }: Navigation & {
  toggle: () => void; leave: () => void; label: string; children?: ReactNode;
}) {
  const { chosen, choose } = useShade();
  const dark = chosen === 'midnight';
  const { unread } = useActivity();
  return (
    <header className="room-head">
      <span className="room-word">Dojo</span>
      <Button kind="icon" className="room-menu-key" aria-expanded={expanded} aria-controls="room-nav"
        onClick={toggle} tip="All sections"><Icon name={expanded ? 'x' : 'menu'} />{unread > 0 && <NewDot />}</Button>
      <Recents visit={visit} />
      {label && <Button kind="word" className="room-leave" tip={label} onClick={leave}><span>{label}</span></Button>}
      <Button kind="icon" tip={dark ? 'Switch to Daylight' : 'Switch to Midnight'}
        onClick={() => void choose(dark ? 'daylight' : 'midnight')}><Icon name={dark ? 'sun' : 'moon'} /></Button>
      {children}
    </header>
  );
}

export function PageTrail({ close }: { close: () => void }) {
  const section = useSection();
  return (
    <div className="room-trail">
      <Button kind="word" onClick={close}>Chat</Button>
      <span aria-hidden="true">/</span><span className="flex-1">{section?.label}</span>
      <Button kind="icon" tip="Close" onClick={close}><Icon name="x" /></Button>
    </div>
  );
}

export function RoomMenu({ expanded, visit, wordy, toggleWordy, reset }: Navigation & {
  wordy: boolean; toggleWordy: () => void; reset: () => void;
}) {
  const section = useSection();
  const { unread } = useActivity();
  return (
    <nav id="room-nav" className="room-menu" aria-label="Dojo controls" aria-hidden={!expanded}>
      {items.map(({ label, path, icon }, i) => {
        const angle = i * 2 * Math.PI / items.length;
        const trace = label === 'Wordy';
        return (
          <Button key={label} kind="word" aria-current={path === section?.path ? 'page' : undefined}
            aria-pressed={trace ? wordy : undefined}
            style={{ '--x': Math.sin(angle), '--y': -Math.cos(angle), '--delay': i * 22 + 'ms' } as CSSProperties}
            onClick={path ? () => visit(path) : trace ? toggleWordy : reset}>
            <Icon name={icon} />{label}{path === '/activity' && <Count n={unread} />}
          </Button>
        );
      })}
    </nav>
  );
}
