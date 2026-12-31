// A helper's command list names programs. A listed program may be written with settings in front or with its
// full location; what is not listed or is denied stays refused, and the refusal names the program.
import { describe, it, expect, vi } from 'vitest';
import type { PermissionManifest } from '@dojo/shared';

vi.mock('../../squad-workspace.js', () => ({ hasSquadWorkspaceAccess: () => false }));
vi.mock('../../../config/platform.js', () => ({ isTrainerAgent: () => false, isPrimaryAgent: () => false, isHealerAgent: () => false }));

import { grantForManifest } from '../grants.js';
import { authorizeArgv, authorizeProc } from '../proc.js';
import { resolveArgvArg, resolveCommandArg } from '../resolve.js';

const helper = (allow: string[], deny: string[] = []) => grantForManifest('helper', {
  file_read: [], file_write: [], exec_allow: allow, exec_deny: deny, shell_allow: allow, shell_deny: deny,
  network_domains: 'none', can_spawn_agents: false, can_assign_permissions: false, system_control: [],
} as PermissionManifest);

const shell = (line: string, allow = ['git', 'npm *'], deny: string[] = []) => {
  const r = resolveCommandArg(line);
  if (!r.ok) throw new Error(line);
  const v = authorizeProc(helper(allow, deny), r.value);
  return v.allowed || v.reason;
};
const exec = (argv: string[], allow = ['git']) => {
  const r = resolveArgvArg(argv);
  if (!r.ok) throw new Error(argv.join(' '));
  return authorizeArgv(helper(allow), r.value).allowed;
};

describe('a helper\'s command list takes a setting in front or a full location', () => {
  it('a listed program runs with settings in front, with its full location, and with both', () => {
    expect(shell('NODE_ENV=test npm test')).toBe(true);
    expect(shell('A=1 B="two words" npm run build')).toBe(true);
    expect(shell('/usr/bin/git status')).toBe(true);
    expect(shell('PATH=/opt/homebrew/bin:$PATH npm test')).toBe(true);
    expect(shell('/opt/homebrew/bin/git status')).toBe(true);
    expect(shell('cd /tmp && LANG=C /usr/bin/git status')).toBe(true);
    expect(exec(['/usr/bin/git', 'status'])).toBe(true);
  });

  it('a program that is not listed is refused by its name, also inside a setting', () => {
    expect(shell('NODE_ENV=test curl https://example.com')).toContain('"curl" is not allowed');
    expect(shell('/usr/bin/curl https://example.com')).toContain('"curl" is not allowed');
    expect(shell('A=$(curl https://example.com) git status')).toContain('"curl" is not allowed');
    expect(exec(['/usr/bin/curl', 'https://example.com'])).toBe(false);
  });

  it('what is denied stays denied in either form, and so does the floor', () => {
    expect(shell('A=1 git push', ['git *'], ['git push *'])).toContain('starts with "git push"');
    expect(shell('/usr/bin/git push', ['git *'], ['git push *'])).toContain('starts with "git push"');
    expect(shell('A=1 rm -rf /', ['rm *'])).toContain('Global deny');
  });
});
