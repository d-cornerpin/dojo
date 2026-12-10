// An input file is read later, in the job, only if its name still leads to the file the gate checked: one swapped for
// a link to another file (a secret one) after the call is refused, and nothing is sent.
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mintCallCapability, attachCallCapability } from '../../agent/effects/capability.js';
import { grantsForCall } from '../../agent/effects/scopes.js';
import { runWithToolCallId } from '../../agent/turn-state.js';
import { effectsFor } from '../../agent/tools/registry.js';
import { dialGemini } from '../image-gemini.js';
import { readImageAsk } from '../image-inputs.js';
import { PNG, GOOGLE, scriptFetch, googleAnswer, lastBody } from './scripted-picture-provider.js';

afterEach(() => vi.unstubAllGlobals());

/** The image_create call as the gate loop runs it: its declared grants for these arguments, then the job later on. */
async function callThenJob(args: Record<string, unknown>, between: () => void) {
  let job!: Promise<unknown>;
  await runWithToolCallId('a1', 'call-1', async () => {
    attachCallCapability(mintCallCapability({ agentId: 'a1', tool: 'image_create', callId: 'call-1', grants: grantsForCall('a1', effectsFor('image_create'), args) }));
    const read = readImageAsk(args);
    if (!read.ok) throw new Error(read.error);
    job = (async () => {
      await new Promise((r) => setTimeout(r, 5));
      between();
      return dialGemini({ baseUrl: GOOGLE, apiModelId: 'gemini-nano-banana-3', key: 'k', prompt: 'a poster', ask: read.ask, signal: new AbortController().signal });
    })();
  });
  return job;
}

describe('an input swapped for a link after the call is never sent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-input-swap-'));
  const secret = path.join(dir, 'secrets.yaml');
  fs.writeFileSync(secret, 'provider_key: not-a-picture\n');

  it('the file the gate checked is read and sent', async () => {
    const photo = path.join(dir, 'kept.png');
    fs.writeFileSync(photo, PNG);
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }]));
    await callThenJob({ description: 'a poster', inputs: [photo] }, () => {});
    expect(lastBody(sent).contents[0].parts[0]).toEqual({ inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } });
  });

  it('a file replaced by a link to a secret file is refused before anything is sent', async () => {
    const photo = path.join(dir, 'swapped.png');
    fs.writeFileSync(photo, PNG);
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }]));
    const job = callThenJob({ description: 'a poster', inputs: [photo] }, () => { fs.rmSync(photo); fs.symlinkSync(secret, photo); });
    await expect(job).rejects.toThrow(`The file at ${photo} changed after it was given; call image_create again.`);
    expect(sent).toHaveLength(0);
  });
});
