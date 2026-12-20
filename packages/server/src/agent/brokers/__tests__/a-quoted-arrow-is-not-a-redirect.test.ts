// A word the agent quoted whole is never a redirect: `grep "=>" file` only reads the file, so a helper may read a
// public-key list with such a pattern, while a real `>` onto that list stays refused.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', () => ({
  getDb: () => ({ prepare: () => ({ run: () => ({ changes: 0 }), get: () => undefined, all: () => [] }) }),
}));

const { authorizeExecShapedCall } = await import('../exec-seam.js');
const { grantForManifest } = await import('../grants.js');

const helper = grantForManifest('agent-helper', {
  file_read: '*', file_write: '*', exec_allow: ['*'], exec_deny: [], shell_allow: ['*'], shell_deny: [],
  network_domains: 'none', max_processes: 1, can_spawn_agents: false, can_assign_permissions: false, system_control: [],
});
const shell = (line: string): boolean => authorizeExecShapedCall(helper, 'shell', line).allowed;

describe('a quoted arrow is not a redirect', () => {
  it.each([
    'cat ~/.ssh/known_hosts',
    'grep "=>" ~/.ssh/known_hosts',
    "grep -c '->' ~/.ssh/known_hosts",
  ])('allowed: %s', (line) => {
    expect(shell(line)).toBe(true);
  });

  it.each([
    'echo x > ~/.ssh/known_hosts',
    'echo x >"$HOME/.ssh/known_hosts"',
  ])('refused: %s', (line) => {
    expect(shell(line)).toBe(false);
  });
});
