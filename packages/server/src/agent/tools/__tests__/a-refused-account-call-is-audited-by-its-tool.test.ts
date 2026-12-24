// The audit row for a refused Google or Microsoft call names the tool that was refused.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';
import { scratchDojo, HELPER, OPEN_SCOPE } from './scratch-dojo.js';
import { getDb } from '../../../db/connection.js';

vi.mock('../../../google/client.js', () => {
  const answer = async () => ({ ok: true, data: {}, apiEndpoint: 'x' });
  return { googleRead: answer, googleWrite: answer, googleSilentFetch: answer };
});

const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
grants.tools.categories = '*';
grants.integrations.google = { agent: 'read', user: 'read' };
const dojo = await scratchDojo('refused-account-audit', {}, { ...OPEN_SCOPE, grants });

beforeAll(() => {
  getDb().prepare("INSERT INTO google_accounts (id, kind, position, email, enabled, connected) VALUES ('ga', 'agent', 1, 'agent@example.com', 1, 1)").run();
});

describe('a refused account call', () => {
  it('is audited under its tool name', async () => {
    await dojo.run(HELPER, 'forms_delete_form', { form_id: 'f1' });
    const row = getDb().prepare("SELECT target FROM audit_log WHERE agent_id = ? AND result = 'denied'").get(HELPER) as { target: string | null };
    expect(row.target).toBe('forms_delete_form');
  });
});
