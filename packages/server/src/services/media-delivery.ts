// The one delivery of a finished picture, speech, song or video: its files copied into the agent's uploads, posted in
// one chat message with no caption, and texted back by iMessage (a video or a too-big file as its link) when asked there.
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type { InboundMeta } from '@dojo/shared';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { deliveredResult, insertMessageIfAbsent } from '../memory/message-store.js';
import { settleAskOnAsyncResult } from '../work/ask-settlement.js';
import { postAgentNotice } from '../agent/agent-notice.js';
import { homeDir } from '../home.js';
import { getMessagesByIds } from '../memory/store.js';
import { engineMayRouteTo } from '../agent/access/engine-route.js';
import { replyAddressFor, type ReplyAddress } from '../agent/v2/channel-sender.js';
import { queueReply } from '../agent/v2/deliveries.js';
import { createPublicShare } from './public-share.js';
import { registerSharedFile, sharedFileIdOf, channelLine, opensOnlyOnThisMac } from '../agent/tools/util.js';

const logger = createLogger('media-delivery');

export interface FinishedMedia {
  kind: 'image' | 'audio' | 'music' | 'video';
  agentId: string;
  jobId: string;
  title: string | null;
  /** The generated files, in the order the provider sent them. */
  files: Array<{ filePath: string; mimeType: string; sizeBytes: number }>;
  /** What the agent should know about the result. */
  notes?: string[];
  /** The request the job serves, stamped on the job when the tool was called. */
  conversationId: string | null;
  requestMessageId: string | null;
}

const CATEGORY = { image: 'image', audio: 'audio', music: 'audio', video: 'video' } as const;
/** The plain word for each kind, in what the agent is told. */
export const MEDIA_WORD = { image: 'picture', audio: 'audio', music: 'music', video: 'video' } as const;
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);

const SAVED_AS: Record<string, string> = { 'image/svg+xml': 'SVG file, shown as an Open in canvas chip', 'image/png': 'PNG picture', 'image/jpeg': 'JPEG picture' };

/** One file's chat attachment. An SVG can carry script, so it is never a picture card: it is registered on the guarded
 *  download door and shown only as an image through the canvas chip, filed as text so no reader takes it for a raster. */
function attachmentOf(m: FinishedMedia, f: FinishedMedia['files'][number]) {
  const base = { filename: path.basename(f.filePath), mimeType: f.mimeType, size: f.sizeBytes, path: f.filePath };
  // Every finished file joins the one registry the Files page reads; the chat attachment keeps its fresh id.
  if (f.mimeType !== 'image/svg+xml') { registerSharedFile(m.agentId, f.filePath, f.sizeBytes); return { fileId: uuidv4(), ...base, category: CATEGORY[m.kind] }; }
  const shared = sharedFileIdOf(registerSharedFile(m.agentId, f.filePath, f.sizeBytes));
  return { fileId: shared ?? uuidv4(), ...base, category: 'text' as const, ...(shared ? { openInCanvas: true } : {}) };
}

/** Posts the files in one message, queues them for a phone when one is owed, and tells the agent where they are. */
export async function deliverMedia(m: FinishedMedia): Promise<void> {
  const dir = path.join(homeDir(), '.dojo', 'uploads', m.agentId);
  const stem = `${(m.title && slug(m.title)) || m.kind}-${m.jobId.replace(/^(gen|vid)_/, '').slice(0, 8)}`;
  const files = m.files.map((f, n) => {
    const file = path.join(dir, `${stem}${n ? `-${n + 1}` : ''}${path.extname(f.filePath)}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(f.filePath, file);
      return { ...f, filePath: file };
    } catch (err) {
      logger.warn('media delivery: the copy into the uploads folder failed, the generated file is posted', {
        jobId: m.jobId, error: err instanceof Error ? err.message : String(err),
      });
      return f;
    }
  });
  const attachments = files.map((f) => attachmentOf(m, f));
  const id = uuidv4();
  // The engine writes no caption in the agent's voice: the agent is told where the files went and adds its own words.
  insertMessageIfAbsent({
    id, agentId: m.agentId, role: 'assistant', content: '', attachments: JSON.stringify(attachments),
    ...deliveredResult(m.conversationId, m.requestMessageId),
  });
  broadcast({
    type: 'chat:message', agentId: m.agentId,
    message: {
      id, agentId: m.agentId, role: 'assistant' as const, content: '', attachments,
      tokenCount: null, modelId: null, cost: null, latencyMs: null, createdAt: new Date().toISOString(),
    },
  });
  broadcast({ type: 'chat:chunk', agentId: m.agentId, messageId: id, content: '', done: true, modelId: null });
  settleAskOnAsyncResult({ agentId: m.agentId, askMessageId: m.requestMessageId, resultMessageId: id });
  const phone = await queueForPhone(m, files.map((f) => f.filePath));
  const saved = files.map((f) => `${f.filePath} (${SAVED_AS[f.mimeType] ?? f.mimeType})`).join(', ');
  const notes = (m.notes ?? []).map((n) => ` Note: ${n}`).join('');
  postAgentNotice({
    toAgentId: m.agentId, fromName: 'Media delivery', intent: 'image_delivery_outcome', selfIntro: false,
    brief: `your ${MEDIA_WORD[m.kind]} was posted in the dashboard${phone}, with no caption: the Dojo wrote no words around it. ` +
      `Saved: ${saved}.${notes} ${m.kind === 'image' ? 'To work on one again, pass a picture\'s path (for an SVG, its PNG preview) in image_create inputs. ' : ''}` +
      'If you want to say something about it, say it in your own words.',
  });
}

/** Where a request asked by iMessage takes its results: the asker's address, or null (they stay in the dashboard). */
export function iMessageAddressOf(agentId: string, requestMessageId: string | null): ReplyAddress | null {
  if (!requestMessageId || !engineMayRouteTo(agentId, 'imessage')) return null;
  const raw = getMessagesByIds([requestMessageId])[0]?.inboundMeta;
  const asked = raw ? (JSON.parse(raw) as Partial<InboundMeta>) : null;
  return asked?.channel === 'imessage' && asked.sender ? replyAddressFor({ ...asked, channel: 'imessage' }) : null;
}

/** The person who asked by iMessage gets the files through the one reply sender, in order: a video, and any file the
 *  iMessage check refuses, as its link. Returns what the agent is told ('' when nothing was queued); a phone that
 *  cannot be reached never undoes the dashboard post. */
async function queueForPhone(m: FinishedMedia, paths: string[]): Promise<string> {
  try {
    const address = iMessageAddressOf(m.agentId, m.requestMessageId);
    if (!address) return '';
    const { iMessageFileRefusal } = await import('./imessage-bridge.js');
    const root = m.requestMessageId ? { kind: 'ask' as const, id: m.requestMessageId, sourceMessageId: m.requestMessageId, conversationId: m.conversationId } : null;
    const linked = paths.filter((p) => m.kind === 'video' || iMessageFileRefusal(p));
    const links = linked.map((p) => ({ path: p, url: createPublicShare({ sourcePath: p }).url }));
    const text = links.map((l) => channelLine(l.url, l.path)).join('\n');
    const files = paths.filter((p) => !linked.includes(p));
    if (!await queueReply({ agentId: m.agentId, turnNumber: null, root, text, address, files, kind: 'download-links' })) return '';
    if (links.some((l) => opensOnlyOnThisMac(l.url))) {
      return `. No tunnel is running, so the person who asked by iMessage is only texted that ${files.length ? 'the files too big for a text open' : 'it opens'} on this Mac until the tunnel is on${files.length ? '; the other files are texted' : ''}`;
    }
    return ` and is being texted to the person who asked by iMessage${!linked.length ? '' : files.length ? ', the files too big for a text as links' : ' as a link'}`;
  } catch (err) {
    logger.warn('media delivery: the phone copy was not queued', { jobId: m.jobId, error: err instanceof Error ? err.message : String(err) });
    return '';
  }
}
