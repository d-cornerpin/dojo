import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { plainWords, stripVoiceMarkers, type ActivityFile, type ActivityItem } from '@dojo/shared';
import { getChatHistory } from '../lib/api';
import { askedBy, waitingForReply } from '../lib/channel-display';
import { lastWords } from '../lib/chat-history';
import { clockTime } from '../lib/dates';
import { Markdown } from './Markdown';
import { useRightDock } from './RightDockProvider';
import { Button, Icon, NewDot, When } from './ui';

/** What the owner did with it, and when. */
const Dealt = ({ item: { repliedAt, doneAt } }: { item: ActivityItem }) => !repliedAt && !doneAt ? null
  : <span className="arrival__replied"><Icon name={repliedAt ? 'reply' : 'check'} /><span>{repliedAt ? 'You replied' : 'Done'} · <When at={new Date((repliedAt ?? doneAt)!).toISOString()} /></span></span>;

/** The sender in its own color: null is the main agent's accent, undefined not known yet. */
export const AgentName = ({ name, hue }: { name: string; hue: number | null | undefined }) => (
  <b className="agent-name" data-tip={name} style={{ color: hue === undefined ? undefined : hue === null ? 'var(--accent-ink)' : `hsl(${hue}, var(--av-ink))` }}>{name}</b>
);

/** A message as one line of a list: its words, or the names of its files. */
export const lineOf = (item: ActivityItem) => plainWords(item.text) || item.files.map((f) => f.name).join(', ');

function FileButton({ file }: { file: ActivityFile }) {
  const { open } = useRightDock();
  if (file.missing) return <div className="arrival__file"><Icon name="file" /><span>{file.name}<small>This file is no longer available.</small></span></div>;
  return (
    <button type="button" className="arrival__file" aria-label={`Open ${file.name}`}
      onClick={() => open({ kind: 'canvas', title: file.name, url: `${file.url}?inline=1`, path: file.path, borrowed: true })}>
      <Icon name="file" /><span>{file.name}</span><Icon name="external" />
    </button>
  );
}

/** What was said just before the message, quietly. */
function Before({ item }: { item: ActivityItem }) {
  const [said, setSaid] = useState<ReturnType<typeof lastWords>>([]);
  useEffect(() => {
    let current = true;
    void getChatHistory(item.agentId, 40, item.id).then((r) => { if (current && r.ok) setSaid(lastWords(r.data)); });
    return () => { current = false; };
  }, [item.agentId, item.id]);
  if (!said.length) return null;
  return (
    <div className="arrival__before">
      {said.map((m) => <p key={m.id}><strong>{m.mine ? 'You' : item.agentName}</strong> {m.words}</p>)}
    </div>
  );
}

/** One message an agent brought: closed its words in two lines, open all of it, what led to it, its files and the answer. */
export function ActivityRow({ item, hue, open, onToggle, mainAgent, onSeen, onReply, onDone, onReturn }: {
  item: ActivityItem; hue: number | null | undefined; open: boolean; onToggle: () => void; mainAgent: string; onSeen: () => void; onReply: () => void; onDone: () => void; onReturn: () => void;
}) {
  const dock=useRightDock();
  const row = useRef<HTMLElement>(null);
  useLayoutEffect(() => { if (open) row.current?.scrollIntoView?.({ block: 'nearest' }); }, [open]);
  const at = new Date(item.at);
  const { asks, browser, mac } = item;
  const untold = asks?.questions.filter((q) => !plainWords(item.text).includes(q)).join(' · ');
  const waits = asks && <div className="browser-invitation">
    {browser && <Button small kind="main" onClick={()=>{onSeen();dock.open({kind:'browser',agentId:item.agentId,request:browser.id});}}>
      <Icon name="globe" small/>Continue in browser
    </Button>}
    {mac?.live && <Button small kind="main" onClick={() => { onSeen(); dock.open({ kind: 'screen' }); }}><Icon name="screen" small />Open the Mac</Button>}
    {mac && <Button small kind={mac.live ? 'quiet' : 'main'} onClick={() => { window.dispatchEvent(new Event('dojo-mac-returned')); onReturn(); }}>Return to agent</Button>}
    {asks.questions.length > Number(!!browser) + Number(!!mac) && <>{!open && <Button small kind={browser || mac ? 'quiet' : 'main'} onClick={onReply}>Reply</Button>}<Button small onClick={onDone}>Done</Button></>}
    <span className="t-desc">{untold ? `${askedBy(asks.channel)}: ${untold}` : browser ? askedBy(asks.channel) : waitingForReply(asks.channel)}</span>
    {mac && !mac.live && <p className="t-desc w-full">To open this Mac here, turn on Screen Sharing in <Link to="/settings?tab=integrations" className="link">Settings, Integrations</Link>.</p>}
  </div>;
  return (
    <article ref={row} id={`activity-${item.id}`} className={open ? 'arrival arrival--open' : 'arrival'}>
      <button type="button" className="arrival__head" aria-expanded={open} onClick={onToggle}>
        <span className="arrival__from">
          {!item.seen && <NewDot />}
          <AgentName name={item.agentName} hue={hue} />
        </span>
        <span className="arrival__copy">
          {!open && <><span className="arrival__line">{lineOf(item)}</span><Dealt item={item} /></>}
        </span>
        <span className="arrival__when">
          {item.files.length > 0 && <span className="arrival__clip" role="img" aria-label={item.files.length > 1 ? `${item.files.length} files` : 'A file'}>
            <Icon name="clip" />{item.files.length > 1 && item.files.length}</span>}
          <time dateTime={at.toISOString()} data-tip={at.toLocaleString()}>{clockTime(at)}</time>
        </span>
        <Icon name={open ? 'up' : 'down'} />
      </button>
      {!open && waits}
      {open && (
        <div className="arrival__more">
          <Before item={item} />
          {waits}
          <div className="arrival__full"><Markdown content={stripVoiceMarkers(item.text)} /></div>
          {item.files.length > 0 && <div className="arrival__files">{item.files.map((f) => <FileButton key={f.path} file={f} />)}</div>}
          {item.agentEnded && <p className="arrival__ended">{item.agentName} has finished and is gone</p>}
          <div className="arrival__answer">
            <Button kind="main" className="max-w-full" onClick={onReply}><Icon name="reply" /><span className="truncate">{item.agentEnded ? `Ask ${mainAgent} about this` : `Reply to ${item.agentName}`}</span></Button>
            <Dealt item={item} />
          </div>
        </div>
      )}
    </article>
  );
}
