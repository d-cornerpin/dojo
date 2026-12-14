// A helper whose grant allows any file_write still cannot write into ~/.ssh, the folder that decides who may
// sign in to this Mac; the main agent writes there, and the public list stays readable by either.

import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';

const PRIMARY = 'primary-agent';
vi.mock('../../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../../config/platform.js')>()),
  isPrimaryAgent: (id: string) => id === PRIMARY,
}));

const { authorizeFs } = await import('../fs.js');
const { resolvePathArg } = await import('../resolve.js');
const { grantForManifest } = await import('../grants.js');
const { PRIMARY_AGENT_PERMISSIONS } = await import('../../manifest.js');
const { homeDir } = await import('../../../home.js');

const main = grantForManifest(PRIMARY, PRIMARY_AGENT_PERMISSIONS);
const helper = grantForManifest('agent-helper', {
  file_read: '*', file_write: '*', exec_allow: ['*'], exec_deny: [], shell_allow: ['*'], shell_deny: [],
  network_domains: 'none', max_processes: 1, can_spawn_agents: false, can_assign_permissions: false, system_control: [],
});

const file = (grant: ReturnType<typeof grantForManifest>, kind: 'fs_read' | 'fs_write', p: string): boolean => {
  const r = resolvePathArg(p);
  return r.ok && authorizeFs(grant, kind, r.value).allowed;
};

describe('a helper cannot write into the SSH folder with its file tools', () => {
  it.each(['~/.ssh/authorized_keys', '~/.ssh/config', '~/.ssh/new_file'])('helper write: %s', (p) => {
    expect(file(helper, 'fs_write', p)).toBe(false);
  });

  it.each(['~/.ssh/authorized_keys', '~/.ssh/config', '~/.ssh/new_file'])('main agent write: %s', (p) => {
    expect(file(main, 'fs_write', p)).toBe(true);
  });

  it('the public list stays readable by the helper', () => {
    expect(file(helper, 'fs_read', path.join(homeDir(), '.ssh', 'authorized_keys'))).toBe(true);
  });
});
