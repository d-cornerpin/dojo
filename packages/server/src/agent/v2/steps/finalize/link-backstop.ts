// Download-link backstop: the engine adds a "Download:" line the reply left out, from the turn's `turn_artifacts`
// rows. A shared file's link is added wherever the reply goes; a written file gets one only when the reply goes to the
// owner off the dashboard (there the opened file is enough), never for a file the reply already carries or a secret file.

import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '../../../../logger.js';
import { insertMessageIfAbsent } from '../../../../memory/message-store.js';
import { sharePathGuard } from '../../../path-guards.js';
import { registerLinkForPerson, channelLine } from '../../../tools/util.js';
import type { ReplyDestination } from '../../reply-destination.js';
import { advance, type AgentTurnState } from '../../state.js';
import type { FinalizeContext } from './index.js';

const logger = createLogger('v2-loop');

/** Returns the advanced state; the caller has proven the reply text non-null. */
export async function appendUndeliveredLinks(
  state: AgentTurnState,
  ctx: FinalizeContext,
  destination: ReplyDestination,
  replyFiles: readonly string[],
): Promise<AgentTurnState> {
  const { agentId, turnNumber, counterparty, broadcast } = ctx;
  const { getCurrentCanvas } = await import('../../../canvas-state.js');
  const { drainTurnLinkArtifacts } = await import('../../../pending-attachments.js');
  const currentCanvasPath = getCurrentCanvas(agentId)?.path ?? null;
  const replyText = state.lastAssistantTextForIM as string;
  const forChannel: string[] = [];
  const forDashboard: string[] = [];
  const seen = new Set<string>();
  // A shared row first: a file both written and shared gets its shared link.
  const links = drainTurnLinkArtifacts(agentId, turnNumber).sort((a, b) => Number(!!b.url) - Number(!!a.url));
  // A file whose link the reply already holds, any of its links, gets no line.
  const held = new Set(links.filter((l) => l.url && replyText.includes(l.url)).map((l) => l.path));
  for (const link of links) {
    const key = link.path ?? link.url;
    if (!key || seen.has(key) || held.has(link.path) || (link.path && replyFiles.includes(link.path))) continue;
    seen.add(key);
    if (link.url) {
      forChannel.push(channelLine(link.url, link.path ?? link.url));
      // The open canvas stands in for a download, not for a public address that was asked for.
      if (link.path !== currentCanvasPath || link.url.includes('/share/')) forDashboard.push(`Download: ${link.url}`);
      continue;
    }
    if (!link.path || destination === 'dashboard' || counterparty.relation !== 'owner' || !(await sharePathGuard('share_file', link.path)).allowed) continue;
    const url = registerLinkForPerson(agentId, link.path, link.size);
    if (!url) continue;
    forChannel.push(channelLine(url, link.path));
  }
  if (destination !== 'dashboard' && forChannel.length > 0) {
    state = advance(state, { lastAssistantTextForIM: `${replyText.trimEnd()}\n\n${forChannel.join('\n')}` });
  }
  if (forDashboard.length > 0) {
    const linkBlock = forDashboard.join('\n');
    const linkMsgId = uuidv4();
    insertMessageIfAbsent({ id: linkMsgId, agentId, role: 'assistant', content: linkBlock, turnNumber });
    broadcast({
      type: 'chat:message',
      agentId,
      message: {
        id: linkMsgId, agentId, role: 'assistant' as const,
        content: linkBlock,
        tokenCount: null, modelId: null, cost: null, latencyMs: null,
        createdAt: new Date().toISOString(),
      },
    });
    logger.info('delivered shared file link(s) the reply omitted', { agentId, count: forDashboard.length, turnNumber }, agentId);
  }
  return state;
}
