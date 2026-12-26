import type { InboundMeta, ReplyReference } from '@dojo/shared';
import { plainWords } from '../lib/chat-history';
import { Button, Icon } from './ui';

/** Above the box: the message the next send answers, and the way to drop it. */
export const ReplyTag = ({ reply, to, onRemove }: { reply: ReplyReference; to: string; onRemove: () => void }) => (
  <div className="reply-tag">
    <Icon name="reply" small />
    <div className="reply-tag__words">
      <strong>{reply.from === null ? `Reply to ${to}` : `Ask ${to} about ${reply.from}’s message`}</strong>
      <span>{plainWords(reply.text)}</span>
    </div>
    <Button kind="icon" small tip="Remove message reference" onClick={onRemove} onPointerDown={(e) => e.preventDefault()}>
      <Icon name="x" small />
    </Button>
  </div>
);

/** In his bubble: what that message answered. */
export function ReplyQuote({ meta }: { meta?: string | null }) {
  if (!meta?.includes('"replyTo"')) return null;
  const { replyTo } = JSON.parse(meta) as InboundMeta;
  return replyTo ? <div className="reply-quote"><Icon name="reply" small /><span>{plainWords(replyTo.text)}</span></div> : null;
}
