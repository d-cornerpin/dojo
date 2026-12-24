// A helper holding Google at the read level is offered the attachment download, which only reads the
// mailbox, and is not offered sending.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';

vi.mock('../../../google/client.js', () => {
  const answer = async () => ({ ok: true, data: { data: Buffer.from('hello').toString('base64url') }, apiEndpoint: 'x' });
  return { googleRead: answer, googleWrite: answer, googleSilentFetch: answer };
});

import { scratchDojo, HELPER, OPEN_SCOPE } from '../../tools/__tests__/scratch-dojo.js';
import { getDb } from '../../../db/connection.js';
import { getFilteredTools } from '../../tools/surface.js';

const readOnly = cloneGrants(MOST_RESTRICTIVE_GRANTS);
readOnly.tools.categories = '*';
readOnly.integrations.google = { agent: 'read', user: 'read' };
const dojo = await scratchDojo('read-level-attachment', {}, { ...OPEN_SCOPE, grants: readOnly });

beforeAll(() => {
  getDb().prepare("INSERT INTO google_accounts (id, kind, position, email, enabled, connected) VALUES ('ga', 'agent', 1, 'agent@example.com', 1, 1)").run();
});

describe('a read-level helper and a mail attachment', () => {
  it('is offered the download and not the send', () => {
    const names = getFilteredTools(HELPER).map((t) => t.name);
    expect(names).toContain('gmail_read_attachment');
    expect(names).not.toContain('gmail_send');
  });

  it('downloads it', async () => {
    const out = await dojo.text(HELPER, 'gmail_read_attachment', { message_id: 'm1', attachment_id: 'a1', filename: 'note.txt' });
    expect(out).toContain('Attachment saved to');
  });
});
