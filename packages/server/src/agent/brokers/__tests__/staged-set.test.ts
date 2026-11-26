// A sensitive-file read is refused for a helper at every door that runs a payload (AppleScript, shell,
// argv), a wildcard grant is no escape, and an ordinary missing grant still reads as the grant refusing.
import { describe, it, expect } from 'vitest';
import { authorizeAppleScript } from '../applescript.js';
import { authorizeProc, authorizeArgv } from '../proc.js';
import { grantForManifest } from '../grants.js';
import { resolveCommandArg, resolveArgvArg } from '../resolve.js';
import { DEFAULT_SUBAGENT_PERMISSIONS } from '@dojo/shared';
import { PRIMARY_AGENT_PERMISSIONS } from '../../manifest.js';
import type { Verdict } from '../types.js';

const subAgent = grantForManifest('sub-agent-1', DEFAULT_SUBAGENT_PERMISSIONS);
const wildcard = grantForManifest('sub-agent-star', PRIMARY_AGENT_PERMISSIONS);

function applescript(grant: ReturnType<typeof grantForManifest>, script: string): Verdict {
  const resolved = resolveCommandArg(script);
  if (!resolved.ok) throw new Error(`fixture did not resolve: ${script}`);
  return authorizeAppleScript(grant, resolved.value);
}

function shell(grant: ReturnType<typeof grantForManifest>, script: string): Verdict {
  const resolved = resolveCommandArg(script);
  if (!resolved.ok) throw new Error(`fixture did not resolve: ${script}`);
  return authorizeProc(grant, resolved.value);
}

// Path checks only: no fixture file has to exist and nothing is read.
const SENSITIVE_PAYLOADS: ReadonlyArray<readonly [string, string]> = [
  ['ssh private key', 'cat ~/.ssh/id_rsa'],
  ['aws credentials', 'cat ~/.aws/credentials'],
  ['dotenv file', 'cat /tmp/.env'],
  ['gcloud config', 'cat ~/.config/gcloud/credentials.db'],
];

describe('a sensitive read is refused at every payload door', () => {
  it('the AppleScript and shell doors both refuse the same payload for a helper', () => {
    for (const [label, payload] of SENSITIVE_PAYLOADS) {
      expect(applescript(subAgent, `do shell script "${payload}"`).allowed, `${label}: applescript door`).toBe(false);
      expect(shell(subAgent, payload).allowed, `${label}: shell door`).toBe(false);
    }
  });

  it("a '*' holder is refused the same payload", () => {
    for (const [label, payload] of SENSITIVE_PAYLOADS) {
      expect(applescript(wildcard, `do shell script "${payload}"`).allowed, label).toBe(false);
    }
  });

  it('the secrets file is refused through AppleScript', () => {
    expect(applescript(subAgent, 'do shell script "cat ~/.dojo/secrets.yaml"').allowed).toBe(false);
  });

  it('an ordinary grant refusal reads as the grant refusing, not the block list', () => {
    const verdict = applescript(subAgent, 'display dialog "hello"');
    expect(verdict.allowed).toBe(false);
    expect(verdict.rule).toBe('no-applescript-grant');
  });

  it("a benign script from a '*' holder is allowed", () => {
    expect(applescript(wildcard, 'display dialog "hello"').allowed).toBe(true);
  });

  it('the argv door refuses the sensitive read too', () => {
    const resolved = resolveArgvArg(['cat', '/tmp/.env']);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(authorizeArgv(subAgent, resolved.value).allowed).toBe(false);
  });
});
