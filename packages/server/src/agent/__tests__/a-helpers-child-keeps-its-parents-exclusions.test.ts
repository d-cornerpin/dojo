// What a helper is forbidden by name, the helpers it makes are forbidden too.
import { describe, it, expect } from 'vitest';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';
import { scratchDojo, HELPER, OPEN_SCOPE } from '../tools/__tests__/scratch-dojo.js';
import { getDb } from '../../db/connection.js';
import { resolveChildScope } from '../scope.js';
import { resolveSpawnGrants } from '../access/authorize.js';
import { getAccessGrants } from '../access/read.js';
import { getAgentPermissions } from '../manifest.js';

const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
grants.tools.categories = '*';
grants.tools.deny = ['web_fetch'];
grants.integrations.google = { agent: 'full', user: 'none', accounts: { mail: 'read' } };
await scratchDojo('child-exclusions', {}, { ...OPEN_SCOPE, exec_deny: ['curl *'], shell_deny: ['ssh *'], grants });

describe('a child of a helper with exceptions', () => {
  it('is refused the same commands, tools and account writes, named or defaulted', () => {
    getDb().prepare("INSERT INTO google_accounts (id, kind, position, email, enabled, connected) VALUES ('mail', 'agent', 1, 'agent@example.com', 1, 1)").run();
    for (const asked of [undefined, { exec_allow: ['*'], exec_deny: [] }]) {
      const scope = resolveChildScope(asked, getAgentPermissions(HELPER), 'child');
      expect(scope.ok && scope.manifest.exec_deny).toContain('curl *');
      expect(scope.ok && scope.manifest.shell_deny).toEqual(expect.arrayContaining(['ssh *']));
    }
    const made = resolveSpawnGrants({ integrations: { google: { agent: 'full' } } }, getAccessGrants(HELPER), false, { deny: [] });
    expect(made.ok && made.grants.tools.deny).toContain('web_fetch');
    expect(made.ok && made.grants.integrations.google.accounts).toEqual({ mail: 'read' });
  });
});
