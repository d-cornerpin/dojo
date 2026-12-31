// Graph answers a list in pages and names the next one in `@odata.nextLink`. This reads a list
// to its end so a busy calendar is not silently cut after the first page.

import { stripHtmlTags } from '../agent/html-text.js';
import { msGraphRead } from './client.js';

/** Every page's `value` joined, or the first failure. Stops when no next link is given or one repeats. */
export async function readAllPages<T = unknown>(
  firstEndpoint: string,
  agentId: string,
  agentName: string,
  action: string,
  details: Record<string, unknown>,
  accountId: string,
  /** Stop once this many items are read (and give back exactly that many). Absent: read to the end. */
  limit?: number,
  /** Stop after the page that makes this true of everything read so far. */
  enough?: (value: T[]) => boolean,
): Promise<{ ok: true; value: T[] } | { ok: false; error: string }> {
  const value: T[] = [];
  const seen = new Set<string>();
  let next: string | undefined = firstEndpoint;
  while (next && !seen.has(next)) {
    seen.add(next);
    const page = await msGraphRead(next, agentId, agentName, action, details, accountId);
    if (!page.ok) return { ok: false, error: page.error ?? 'unknown error' };
    const data = page.data as { value?: T[]; '@odata.nextLink'?: string } | null;
    value.push(...(data?.value ?? []));
    next = data?.['@odata.nextLink'];
    if ((limit !== undefined && value.length >= limit) || enough?.(value)) break;
  }
  return { ok: true, value: limit !== undefined ? value.slice(0, limit) : value };
}

/** A Teams message as words: entities read, a link's address kept, an emoji as its character, a picture named. */
export function teamsMessageText(body: { content?: string; contentType?: string } | undefined): string {
  const content = body?.content ?? '';
  if (body?.contentType !== 'html') return content;
  const marked = content.replace(/<emoji\b[^>]*?\salt="([^"]*)"[^>]*>(?:<\/emoji>)?/gi, '$1').replace(/<img\b[^>]*>/gi, '[picture]');
  return stripHtmlTags(marked, { keepLinks: true });
}

/** Teams message body for the read result: cut at 500 characters, and a cut says so to the agent. */
export function teamsBodyShown(body: string): string {
  return body.length > 500 ? `${body.slice(0, 500)}… [truncated; ${body.length} chars]` : body;
}

export type TeamsMessage = { id: string; from?: { user?: { displayName: string } }; body: { content: string; contentType: string }; createdDateTime: string; attachments?: Array<{ contentType?: string }>; replies?: TeamsMessage[] };
