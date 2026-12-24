// What the exported zip holds: one README.md and one manifest.json, the folder's own files at any depth, no home
// folder path, and no secret from the description or a saved login's name. Driven through exportTechnique.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
vi.mock('../../agent/model.js', () => ({ callModel: vi.fn().mockRejectedValue(new Error('no model in tests')) }));

const { scratchDojo } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { home } = await scratchDojo('package-holds', { 'Projects/outside.txt': 'OUTSIDE-TEXT' });
const { createTechnique } = await import('../store.js');
const { exportTechnique } = await import('../share-export.js');

const KEY = `ghp_${'a1B2'.repeat(8)}`;
let names: string[] = [];
const text: Record<string, string> = {};

beforeAll(async () => {
  const outside = path.join(home, 'Projects/outside.txt');
  const t = createTechnique({
    name: 'holds', displayName: 'Holds', description: `Uses ${KEY} to sign in`, validateReferences: false,
    instructions: `# T\nRead \`${outside}\` and \`~/nowhere.yaml\`.\nLog in with {{cred:Acme Portal.API Key}} at {{cred:example.com.password}}.`,
  } as never);
  for (const rel of ['README.md', 'manifest.json', 'metadata.json', 'data/metadata.json', 'api/versions/v1.txt']) {
    fs.mkdirSync(path.dirname(path.join(t.directoryPath, rel)), { recursive: true });
    fs.writeFileSync(path.join(t.directoryPath, rel), `OWN ${rel}`);
  }
  const chunks: Buffer[] = [];
  for await (const c of (await exportTechnique(t.id)).stream) chunks.push(Buffer.from(c));
  const zip = await unzipper.Open.buffer(Buffer.concat(chunks));
  names = zip.files.map((f) => f.path);
  for (const f of zip.files) text[f.path] = (await f.buffer()).toString('utf-8');
});
afterAll(() => { fs.rmSync(path.join(home, 'Projects'), { recursive: true, force: true }); });

describe('what a shared technique package holds', () => {
  it('has one entry per name: the new guide and manifest, with the left-out file named', () => {
    expect(names.filter((n) => n === 'README.md' || n === 'manifest.json').sort()).toEqual(['README.md', 'manifest.json']);
    expect(text['README.md']).not.toContain('OWN README.md');
    expect(text['README.md']).toContain('## Files left out');
    expect(JSON.parse(text['manifest.json']).format).toBe('dojo-technique');
  });

  it('keeps a metadata.json or versions folder below the top', () => {
    expect(names).toContain('data/metadata.json');
    expect(names).toContain('api/versions/v1.txt');
    expect(names).not.toContain('metadata.json');
  });

  it('names a bundled file in a manual step and carries no home folder path', () => {
    const deps = JSON.parse(text['dependencies.json']) as { models_or_assets: unknown[]; manual_steps: string[] };
    expect(deps.models_or_assets).toEqual([]);
    expect(deps.manual_steps).toContain('TECHNIQUE.md names "~/Projects/outside.txt"; the file is in this package at bundled-assets/outside.txt, point the reference there.');
    expect(text['bundled-assets/outside.txt']).toBe('OUTSIDE-TEXT');
    expect(text['dependencies.json']).not.toContain(home);
  });

  it('blanks a key in the description and asks nobody for a value no file holds', () => {
    const manifest = JSON.parse(text['manifest.json']) as { technique: { description: string }; placeholders: Array<{ label: string; files: string[] }> };
    expect(manifest.technique.description).toContain('NEEDS_FROM_USER');
    expect(Object.values(text).join('\n')).not.toContain(KEY);
    expect(manifest.placeholders.map((p) => p.label).sort()).toEqual(['API_KEY', 'PASSWORD']);
  });

  it('asks the importer for a saved login whose names hold a space or a dot', () => {
    expect(text['TECHNIQUE.md']).toContain('{{NEEDS_FROM_USER:API_KEY}} at {{NEEDS_FROM_USER:PASSWORD}}');
  });
});
