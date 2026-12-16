// Re-running setup changes only the style lines and the rules of the main agent's soul: every other line the
// owner wrote stays, an edited soul he did not restyle is left alone, and no backup copy is made.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('../../home.js', () => ({ homeDir: () => home.dir }));
vi.mock('../assembler.js', () => ({
  writeSoulFile: (s: { file: string }, c: string) => { const d = path.join(home.dir, '.dojo', 'prompts'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, s.file), c); },
  readSoulFile: (s: { file: string; fallback: string }) => { try { return fs.readFileSync(path.join(home.dir, '.dojo', 'prompts', s.file), 'utf-8'); } catch { return s.fallback; } },
  soulFileForAgent: () => ({ file: 'SOUL.md', fallback: DEFAULT_SOUL_MD }),
}));
vi.mock('../../config/platform.js', async (orig) => ({ ...(await orig<typeof import('../../config/platform.js')>()), getPrimaryAgentId: () => 'x' }));
import { writeOobeSoul } from '../soul-rerun.js';
import { OOBE_STYLE_GUIDES, PAST_STYLE_GUIDES } from '../oobe-soul.js';
import { DEFAULT_SOUL_MD } from '../templates.js';

const file = () => path.join(home.dir, '.dojo', 'prompts', 'SOUL.md');
const put = (t: string) => { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), t); };
const onDisk = () => fs.readFileSync(file(), 'utf-8');
const count = (text: string, part: string) => text.split(part).length - 1;
// An owner-edited soul: the shipped one with his own line under Core Traits and the given guide before Rules.
const edited = (guide: string) => DEFAULT_SOUL_MD
  .replace('## Core Traits\n', '## Core Traits\n- My own line.\n')
  .replace('\n## Rules\n', `${guide}\n\n## Rules\n`);

beforeEach(() => { home.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'soul-rerun-')); });
afterEach(() => { fs.rmSync(home.dir, { recursive: true, force: true }); });

describe('a restyle changes only the style lines', () => {
  it('(a) an edited soul restyled to formal keeps every other line and holds the formal guide once', () => {
    put(edited(OOBE_STYLE_GUIDES.balanced));
    writeOobeSoul({ communicationStyle: 'formal', rules: '' }, true, true);
    expect(onDisk()).toBe(edited(OOBE_STYLE_GUIDES.formal));
    expect(count(onDisk(), OOBE_STYLE_GUIDES.formal)).toBe(1);
  });
  it('(b) a soul holding the guide an earlier version shipped, restyled to formal, holds only the formal guide', () => {
    put(edited(PAST_STYLE_GUIDES[0]));
    writeOobeSoul({ communicationStyle: 'formal', rules: '' }, true, true);
    expect(onDisk()).toBe(edited(OOBE_STYLE_GUIDES.formal));
    for (const line of PAST_STYLE_GUIDES[0].split('\n')) expect(onDisk()).not.toContain(line);
  });
  it('(c) a formal soul with only a rule added keeps formal and ends with the rule', () => {
    put(edited(OOBE_STYLE_GUIDES.formal));
    writeOobeSoul({ rules: 'Use metric units.' }, true, true);
    expect(onDisk()).toContain(OOBE_STYLE_GUIDES.formal);
    expect(onDisk()).not.toContain(OOBE_STYLE_GUIDES.balanced);
    expect(onDisk().endsWith('Use metric units.\n')).toBe(true);
  });
  it('(d) the same rule sent twice is appended once', () => {
    put(edited(OOBE_STYLE_GUIDES.formal));
    writeOobeSoul({ rules: 'Use metric units.' }, true, true);
    writeOobeSoul({ rules: 'Use metric units.' }, true, true);
    expect(count(onDisk(), 'Use metric units.')).toBe(1);
  });
  it('(e) a soul with no known guide gets the asked guide right before Rules and keeps its own line', () => {
    put(DEFAULT_SOUL_MD.replace('## Core Traits\n', '## Core Traits\n- My own line.\n'));
    writeOobeSoul({ communicationStyle: 'formal', rules: '' }, true, true);
    expect(onDisk()).toBe(edited(OOBE_STYLE_GUIDES.formal));
  });
  it('(f) an edited soul that was not restyled is left alone', () => {
    put(edited(OOBE_STYLE_GUIDES.balanced));
    const out = writeOobeSoul({ communicationStyle: 'formal', rules: 'Use metric units.' }, true, false);
    expect(onDisk()).toBe(edited(OOBE_STYLE_GUIDES.balanced));
    expect(out).toEqual({ soul: edited(OOBE_STYLE_GUIDES.balanced), noRules: false });
  });
  it('(g) a soul with no Rules heading is unchanged, says so, and no backup copy is made', () => {
    put('MY WORDS\n');
    const out = writeOobeSoul({ communicationStyle: 'formal', rules: '' }, true, true);
    expect(onDisk()).toBe('MY WORDS\n');
    expect(out).toEqual({ soul: 'MY WORDS\n', noRules: true });
    expect(fs.readdirSync(path.dirname(file()))).toEqual(['SOUL.md']);
  });
  it('(h) first run composes the shipped default with the asked style, whatever was stored', () => {
    put('MY WORDS\n');
    const out = writeOobeSoul({ communicationStyle: 'casual', rules: '' }, false, false);
    expect(onDisk()).toBe(DEFAULT_SOUL_MD.replace('\n## Rules\n', `${OOBE_STYLE_GUIDES.casual}\n\n## Rules\n`));
    expect(out.soul).toBe(onDisk());
  });
  it('(i) an edited soul with no known guide re-run with only a rule gains no style lines', () => {
    put(DEFAULT_SOUL_MD.replace('## Core Traits\n', '## Core Traits\n- My own line.\n'));
    writeOobeSoul({ rules: 'Use metric units.' }, true, true);
    for (const guide of Object.values(OOBE_STYLE_GUIDES)) for (const line of guide.split('\n')) expect(onDisk()).not.toContain(line);
    expect(onDisk()).toContain('- My own line.');
    expect(onDisk().endsWith('Use metric units.\n')).toBe(true);
  });
});
