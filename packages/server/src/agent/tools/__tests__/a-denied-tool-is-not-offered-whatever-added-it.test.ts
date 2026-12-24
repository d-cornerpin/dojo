// The deny list reads the whole advertised surface; a grant offers its tools whatever the allow list names.
import { describe, it, expect, beforeAll } from 'vitest';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';
import { scratchDojo, HELPER, OPEN_SCOPE } from './scratch-dojo.js';
import { getDb } from '../../../db/connection.js';
import { getFilteredTools } from '../surface.js';
import { forgetAccessGrants } from '../../access/read.js';
import { DREAMER_TOOLS_POLICY } from '../../../vault/dreamer-agent.js';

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

  it('the saved-login grant offers its tools past a curated allow list, and the Dreamer\'s deny list keeps three back', () => {
    const holding = (allow: string[], deny: string[]): string[] => {
      const curated = cloneGrants(grants);
      Object.assign(curated.tools, { allow, deny });
      getDb().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ ...OPEN_SCOPE, grants: curated }), HELPER);
      forgetAccessGrants();
      return offered();
    };
    expect(holding(['file_read'], [])).toContain('credential_get');
    const dreamer = JSON.parse(DREAMER_TOOLS_POLICY) as { allow: string[]; deny: string[] };
    const tools = holding(dreamer.allow, dreamer.deny);
    expect(tools).toContain('credential_add');
    for (const held of ['credential_get', 'credential_update', 'credential_delete']) expect(tools).not.toContain(held);
  });
});
