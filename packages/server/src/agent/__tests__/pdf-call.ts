// One PDF tool call as the executor makes it: the capability comes from the tool's own declared effects.
import fs from 'node:fs';
import path from 'node:path';
import { openCallCapability } from '../effects/scopes.js';
import { runWithToolCallId } from '../turn-state.js';
import { executePdfTool } from '../pdf-tools.js';
import { homeDir } from '../../home.js';

const AGENT = 'agent-pdf-test';

/** The calling agent's uploads folder, made if missing. */
export function uploads(): string {
  const dir = path.join(homeDir(), '.dojo', 'uploads', AGENT);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function pdf(tool: string, args: Record<string, unknown>): Promise<string> {
  return runWithToolCallId(AGENT, 'call-1', async () => {
    openCallCapability(AGENT, tool, 'call-1', args);
    return executePdfTool(tool, args, AGENT);
  });
}

export interface Word { page: number; str: string; x: number; y: number; width: number }

/** Every run of text in a PDF with where it stands, in points from the bottom left. */
export async function words(file: string): Promise<Word[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise;
  const out: Word[] = [];
  for (let page = 1; page <= doc.numPages; page++) {
    for (const item of (await (await doc.getPage(page)).getTextContent()).items) {
      if ('str' in item && item.str.trim()) {
        out.push({ page, str: item.str, x: item.transform[4], y: item.transform[5], width: item.width });
      }
    }
  }
  await doc.destroy();
  return out;
}
