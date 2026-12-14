// A helper refused for WRITING a sensitive file is told the writing is refused; a read refusal of a secret
// still says the Dojo never shows a secret file to an agent. One behaviour: the refusal names what happened.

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
const ssh = path.join(homeDir(), '.ssh');
const refusedText = (line: string): string => {
  const verdict = authorizeExecShapedCall(helper, 'shell', line);
  expect(verdict.allowed).toBe(false);
  return verdict.allowed ? '' : verdict.blockedMessage ?? '';
};

describe('a refused write says it is a write', () => {
  it('a write onto a login-key file is refused as a write, not as a hidden secret', () => {
    const text = refusedText(`cp /tmp/k ${path.join(ssh, 'authorized_keys')}`);
    expect(text).toContain('writing');
    expect(text).not.toContain('never shows a secret');
  });

  it('a read of a private key still says the Dojo never shows a secret', () => {
    expect(refusedText('cat ~/.ssh/id_ed25519')).toContain('never shows a secret');
  });

  it('a write of a private key says the Dojo never shows a secret, not that it may be read', () => {
    const text = refusedText(`cp /tmp/k ${path.join(ssh, 'id_ed25519')}`);
    expect(text).toContain('never shows a secret');
    expect(text).not.toContain('may read');
  });
});
