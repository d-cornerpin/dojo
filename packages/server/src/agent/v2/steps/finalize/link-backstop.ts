// Download-link backstop: the engine adds a "Download:" line the reply left out, from the turn's `turn_artifacts`
// rows. A shared file's link is added wherever the reply goes; a written file gets one only when the reply leaves
// the dashboard (there the opened file is enough), never for a file the reply already carries or a secret file.

import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '../../../../logger.js';
import { insertMessageIfAbsent } from '../../../../memory/message-store.js';
import { sharePathGuard } from '../../../path-guards.js';
import { registerSharedFile, opensOnlyOnThisMac } from '../../../tools/util.js';
import type { ReplyDestination } from '../../reply-destination.js';
import { advance, type AgentTurnState } from '../../state.js';
import type { FinalizeContext } from './index.js';

const logger = createLogger('v2-loop');

/** A link only this Mac can open is never sent off it: the line says so instead. */
const channelLine = (url: string, file: string): string =>
  opensOnlyOnThisMac(url) ? `Download: ${path.basename(file)} opens only on the Mac running the Dojo until its tunnel is on.` : `Download: ${url}`;

/** Returns the advanced state; the caller has proven the reply text non-null. */
export async function appendUndeliveredLinks(
  state: AgentTurnState,
  ctx: FinalizeContext,
  destination: ReplyDestination,
  replyFiles: readonly string[],
): Promise<AgentTurnState> {
  const { agentId, turnNumber, broadcast } = ctx;
  const { getCurrentCanvas } = await import('../../../canvas-state.js');
  const { drainTurnLinkArtifacts } = await import('../../../pending-attachments.js');
  const currentCanvasPath = getCurrentCanvas(agentId)?.path ?? null;
  const replyText = state.lastAssistantTextForIM as string;
  const forChannel: string[] = [];
  const forDashboard: string[] = [];
  const seen = new Set<string>();
  // A shared row first: a file both written and shared gets its shared link.
  for (const link of drainTurnLinkArtifacts(agentId, turnNumber).sort((a, b) => Number(!!b.url) - Number(!!a.url))) {
    const key = link.path ?? link.url;
    if (!key || seen.has(key) || (link.path && replyFiles.includes(link.path))) continue;
    seen.add(key);
    if (link.url) {
      if (replyText.includes(link.url)) continue;
      forChannel.push(channelLine(link.url, link.path ?? link.url));
      if (link.path !== currentCanvasPath) forDashboard.push(`Download: ${link.url}`);
      continue;
    }
    if (!link.path || destination === 'dashboard' || !(await sharePathGuard(agentId, 'share_file', link.path)).allowed) continue;
    const url = registerSharedFile(agentId, link.path, link.size);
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
