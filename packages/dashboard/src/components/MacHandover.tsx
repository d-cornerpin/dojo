import type { ActivityItem } from '@dojo/shared';
import { useToast } from '../hooks/useToast';
import { markActivitySeen, returnMac } from '../lib/api';
import { useRightDock } from './RightDockProvider';
import { Button, Icon } from './ui';

const seen = (item: ActivityItem) => { if (!item.seen) void markActivitySeen({ ids: [item.id] }); };

/** Gives back the Mac he was handed at this message: the one way, wherever he presses it. The live view hears it first and lets go. */
export function ReturnMac({ item, kind = 'main', label = 'Return to agent' }: { item: ActivityItem; kind?: 'main' | 'quiet'; label?: string }) {
  const toast = useToast();
  const giveBack = async () => {
    window.dispatchEvent(new Event('dojo-mac-returned'));
    const r = await returnMac(item.id);
    if (r.ok) seen(item); else toast.error(r.error);
  };
  return <Button small kind={kind} onClick={() => void giveBack()}>{label}</Button>;
}

/** What he can do with the Mac an agent handed him, the same in Activity and under the message in the chat. */
export function MacHandover({ item }: { item: ActivityItem }) {
  const { open } = useRightDock();
  const live = item.mac?.live;
  return <>
    {live && <Button small kind="main" onClick={() => { seen(item); open({ kind: 'screen' }); }}><Icon name="screen" small />Open the Mac</Button>}
    <ReturnMac item={item} kind={live ? 'quiet' : 'main'} />
  </>;
}
