// ════════════════════════════════════════════════════════════════════════════════
// t159 H (v3.3.3 run 7) — A FILE READ HANDS THE AGENT A PAGE IT CAN SEE WHOLE.
//
// The witness (S4 L3): `file_read` returned "lines 143-718 of 901", 243,752 chars, with its
// "N more lines remain; continue at offset N" footer at the END. The assembler shows the agent at
// most V2_MAX_TOOL_RESULT_TOKENS of any one tool result, kept from the head — about 60,000 chars.
// The needle and the footer were never in view and the agent answered "I read the whole log … there
// is no entry". Two numbers for one fact. The page is now sized to the view's own number
// (`memory/tool-result-view.ts`); the assembler's cap stays as the backstop for unpaged output and its
// note says what was kept.
//
// Driven through the real tool door on a received file (the door fences it before the view is measured),
// and through the assembler's real cap: records, not prose.
// ════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('page-fits');
const { resultViewChars } = await import('../index.js');
const { capLargeToolResultStrings } = await import('../../../memory/assembler.js');
const { V2_MAX_TOOL_RESULT_TOKENS, TOOL_RESULT_VIEW_CHARS, toolResultView } = await import('../../../memory/tool-result-view.js');
const { estimateTokens } = await import('../../../memory/budget.js');
const { toolDefinitions } = await import('../definitions.js');

let tmpDir: string;

beforeEach(() => {
  const uploads = path.join(home, '.dojo', 'uploads', MAIN);
  fs.mkdirSync(uploads, { recursive: true });
  tmpDir = fs.mkdtempSync(path.join(uploads, 't159-h-'));
});
afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

const read = (args: Record<string, unknown>): Promise<string> => text(MAIN, 'file_read', args);

/** The measured shape: ~900 lines of ~270 chars, a needle on the way. */
function bigLog(): { file: string; lines: string[]; needleLine: number } {
  const lines: string[] = [];
  for (let i = 1; i <= 901; i++) lines.push(`entry ${String(i).padStart(4, '0')} ${'x'.repeat(250)}`);
  const needleLine = 777;
  lines[needleLine - 1] = `entry ${needleLine} NEEDLE-4f9c ${'y'.repeat(240)}`;
  const file = path.join(tmpDir, 'ledger.log');
  fs.writeFileSync(file, lines.join('\n'));
  return { file, lines, needleLine };
}

/** What the model's view does to one tool result: the assembler's real cap over a stored tool row. */
function throughTheView(content: string): string {
  const row = {
    id: 'm1', agentId: MAIN, role: 'tool', tokenCount: null,
    content: JSON.stringify([{ type: 'tool_result', tool_use_id: 'tc1', content }]),
  };
  const [out] = capLargeToolResultStrings([row as never]);
  return (JSON.parse(out.content) as Array<{ content: string }>)[0].content;
}

const nextOffset = (page: string): number | null => {
  const m = page.match(/To continue: file_read\(path="[^"]+", offset=(\d+)/);
  return m ? Number(m[1]) : null;
};

describe('t159 H: file_read sizes its page to what the view will show', () => {
  it('a file larger than one view: the page fits under the cap, ends in its continue-at footer, and the cap never fires on it', async () => {
    const { file } = bigLog();
    const page = await read({ path: file });
    expect(page.length).toBeLessThanOrEqual(TOOL_RESULT_VIEW_CHARS);
    expect(estimateTokens(page)).toBeLessThanOrEqual(V2_MAX_TOOL_RESULT_TOKENS);
    expect(page).toMatch(/more lines remain\.\n To continue: file_read\(path="[^"]+", offset=\d+, limit=\d+\)/);
    // The view shows it whole: the footer is the end of what the agent sees, and nothing was cut.
    expect(throughTheView(page)).toBe(page);
    expect(page.length).toBeLessThanOrEqual(resultViewChars('file_read', page));   // t200: the executor admits it whole
  });

  it('paging to the end visits every line exactly once, and the needle is found', async () => {
    const { file, lines, needleLine } = bigLog();
    const seen: number[] = [];
    let offset: number | null = 0;
    let pages = 0;
    let sawNeedle = false;
    while (offset !== null) {
      const page = await read({ path: file, offset });
      const viewed = throughTheView(page);
      expect(viewed).toBe(page);   // every page, whole, in view
      for (const row of page.split('\n')) {
        const m = row.match(/^\s*(\d+)\t/);
        if (m) seen.push(Number(m[1]));
        if (row.includes('NEEDLE-4f9c')) sawNeedle = true;
      }
      offset = nextOffset(page);
      pages++;
      expect(pages).toBeLessThan(50);
    }
    expect(seen).toEqual(Array.from({ length: lines.length }, (_, i) => i + 1));
    expect(sawNeedle, `line ${needleLine} was never in a viewed page`).toBe(true);
    expect(pages).toBeGreaterThan(1);
  });

  it('the page fits even when the footer\'s own line is long (a long path)', async () => {
    const deep = path.join(tmpDir, 'a'.repeat(90), 'b'.repeat(90));
    fs.mkdirSync(deep, { recursive: true });
    const file = path.join(deep, 'big.log');
    fs.writeFileSync(file, Array.from({ length: 3000 }, (_, i) => `row ${i} ${'z'.repeat(120)}`).join('\n'));
    const page = await read({ path: file });
    expect(page.length).toBeLessThanOrEqual(TOOL_RESULT_VIEW_CHARS);
    expect(throughTheView(page)).toBe(page);
  });

  it('file_read\'s own declared cap is the same number as the view (no second figure)', () => {
    const def = toolDefinitions.find((t) => t.name === 'file_read')!;
    expect(def.maxResultTokens).toBe(V2_MAX_TOOL_RESULT_TOKENS);
  });
});

describe('t159 H: the backstop for unpaged output says what it kept', () => {
  // t200: what the backstop keeps is now the WHOLE (on the row, read by `tool_result_read`); the
  // view says how big the whole is and what of it is shown, and never offers a cut result as whole.
  it('an oversized result keeps its head in view and names the whole size and how to read the rest', () => {
    const big = 'q'.repeat(TOOL_RESULT_VIEW_CHARS * 3);
    const viewed = throughTheView(big);
    expect(viewed.startsWith('q'.repeat(1000))).toBe(true);
    expect(viewed).toMatch(/KEPT WHOLE, NOT ALL SHOWN: this tool result is 180,000 characters \(~45,000 tokens\)/);
    expect(viewed).toContain('tool_result_read({"id":"tc1"');
    expect(viewed).not.toMatch(/tokens truncated/);   // the old wording said how much was LOST, never what was kept
  });

  it('the shared view is the identity within the view, and the same note comes from the in-place door', () => {
    const fits = 'w'.repeat(TOOL_RESULT_VIEW_CHARS);
    expect(toolResultView(fits, 'tc1')).toBe(fits);
    expect(toolResultView(fits + 'w', 'tc1')).toMatch(/KEPT WHOLE, NOT ALL SHOWN/);
  });
});
