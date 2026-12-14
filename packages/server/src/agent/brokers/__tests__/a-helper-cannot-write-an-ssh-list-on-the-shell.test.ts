// A helper's shell write onto a public-key list (~/.ssh/authorized_keys, known_hosts) is refused: there the name
// is where the line writes, not what it reads. Its reads of those lists, and its writes elsewhere, are allowed.

import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';

vi.mock('../../../db/connection.js', () => ({
  getDb: () => ({ prepare: () => ({ run: () => ({ changes: 0 }), get: () => undefined, all: () => [] }) }),
}));

const { authorizeExecShapedCall } = await import('../exec-seam.js');
const { grantForManifest } = await import('../grants.js');
const { homeDir } = await import('../../../home.js');

const helper = grantForManifest('agent-helper', {
  file_read: '*', file_write: '*', exec_allow: ['*'], exec_deny: [], shell_allow: ['*'], shell_deny: [],
  network_domains: 'none', max_processes: 1, can_spawn_agents: false, can_assign_permissions: false, system_control: [],
});
const shell = (line: string): boolean => authorizeExecShapedCall(helper, 'shell', line).allowed;
const ssh = path.join(homeDir(), '.ssh');

describe('a helper cannot write an SSH list on the shell', () => {
  it.each([
    'echo k | tee -a ~/.ssh/authorized_keys',
    'cp /tmp/k ~/.ssh/authorized_keys',
    'mv /tmp/k ~/.ssh/known_hosts',
    'rsync /tmp/k ~/.ssh/authorized_keys',
    'rm ~/.ssh/authorized_keys',
    `sed -i '' 's/a/b/' ${path.join(ssh, 'authorized_keys')}`,
    `sed -i '' 's/a/b/' ${path.join(ssh, 'authorized_keys')} /tmp/x`,
    `sed --in-place 's/a/b/' ${path.join(ssh, 'known_hosts')}`,
    'echo k > ~/.ssh/authorized_keys',
    'echo k >> ~/.ssh/authorized_keys',
    'echo k>>~/.ssh/authorized_keys',
    'echo k >| ~/.ssh/known_hosts',
  ])('refused: %s', (line) => {
    expect(shell(line)).toBe(false);
  });

  it('reading a list, and writing an ordinary file, are allowed', () => {
    expect(shell('cat ~/.ssh/known_hosts')).toBe(true);
    expect(shell('cp ~/.ssh/known_hosts /tmp/kh')).toBe(true);
    expect(shell('echo k | tee /tmp/out')).toBe(true);
    expect(shell('ls ~/.ssh/known_hosts 2>&1')).toBe(true);
    expect(shell('echo k > /tmp/out')).toBe(true);
  });
});
