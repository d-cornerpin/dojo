// The deny list reads the whole advertised surface, and the saved-login tools follow the allow list like any other.
import { describe, it, expect, beforeAll } from 'vitest';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';
import { scratchDojo, HELPER, OPEN_SCOPE } from './scratch-dojo.js';
import { getDb } from '../../../db/connection.js';
import { getFilteredTools } from '../surface.js';

const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
grants.tools.categories = '*';
grants.tools.deny = ['gmail_label'];
grants.integrations.google = { agent: 'full', user: 'none' };
grants.integrations.credentials = true;
await scratchDojo('denied-appended-tool', {}, { ...OPEN_SCOPE, grants });

beforeAll(() => {
  getDb().prepare("INSERT INTO google_accounts (id, kind, position, email, enabled, connected, send_email) VALUES ('ga', 'agent', 1, 'agent@example.com', 1, 1, 1)").run();
});
const offered = (): string[] => getFilteredTools(HELPER).map((t) => t.name);

describe('a tool added after the built-in list', () => {
  it('is not offered when the deny list names it', () => {
    expect(offered()).toContain('gmail_search');
    expect(offered()).not.toContain('gmail_label');
  });

  it('a saved-login tool outside a curated allow list is not offered', () => {
    const curated = cloneGrants(grants);
    curated.tools.allow = ['file_read', 'credential_list'];
    getDb().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ ...OPEN_SCOPE, grants: curated }), HELPER);
    expect(offered()).toContain('credential_list');
    expect(offered()).not.toContain('credential_get');
  });
});
