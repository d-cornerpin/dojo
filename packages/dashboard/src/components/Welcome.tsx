import { Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ActivityItem } from '@dojo/shared';
import { useAgentHues } from '../hooks/useAgentHues';
import { AgentName, lineOf } from './ActivityRow';
import { MacHandover } from './MacHandover';
import { Button, Icon, When } from './ui';

/** Where the chat comes to rest: at its end, or at the welcome with a strip of the earlier conversation above it. A
 *  problem report that waits for him stands below both, and is the end. */
export function restingTop(box: HTMLElement): number {
  const welcome = box.querySelector<HTMLElement>('.welcome');
  if (!welcome || box.querySelector('.report-preview')) return box.scrollHeight - box.clientHeight;
  const strip = parseFloat(getComputedStyle(welcome).scrollMarginTop) || 0;
  welcome.style.minHeight = `${box.clientHeight - strip}px`;
  return welcome.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - strip;
}

/** While you were away: up to three messages, as the last thing in the chat. `yours` is what waits on him now. */
export function Welcome({ items, yours }: { items: ActivityItem[]; yours: ActivityItem[] }) {
  const navigate = useNavigate();
  const hueOf = useAgentHues();
  return (
    <section className="welcome" aria-labelledby="welcome-title">
      <div className="welcome__inner">
        <p className="t-label">{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
        <h2 id="welcome-title" className="t-page">While you were away</h2>
        <div className="welcome__list">
          {items.map((item) => {
            const line = lineOf(item);
            const first = /^.{20,}?[.?!](?=\s)/.exec(line)?.[0] ?? line;
            const handover = yours.find((i) => i.mac && i.id === item.id);
            return <Fragment key={item.id}>
              <button type="button" className="welcome__row" onClick={() => navigate(`/activity?open=${encodeURIComponent(item.id)}`)}>
                <span className="welcome__from">
                  <AgentName name={item.agentName} hue={hueOf(item.agentId)} /><When at={new Date(item.at).toISOString()} />
                  {item.files.length > 0 && <Icon name="clip" />}
                </span>
                <span className="welcome__line">{first}<span>{line.slice(first.length)}</span></span>
                <Icon name="right" />
              </button>
              {handover && <div className="col-span-full flex flex-wrap gap-1.5 pb-3.5"><MacHandover item={handover} /></div>}
            </Fragment>;
          })}
        </div>
        <Button onClick={() => navigate('/activity')}>View all activity<Icon name="arrow" /></Button>
      </div>
    </section>
  );
}
