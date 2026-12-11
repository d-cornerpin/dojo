// A Word or PowerPoint document the Dojo builds may upload to OneDrive, so an image it embeds is asked the same
// question as an upload: a project .env is refused before anything is built, for the main agent too.

import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('office-embeds', { 'code/site/.env': 'PORT=3000\n' });
const dotenv = path.join(home, 'code', 'site', '.env');

describe('an office document never embeds a secret file', () => {
  it.each([
    ['office_create_word_document', { filename: 'Report.docx', content: [{ type: 'image', path: dotenv }] }],
    ['office_create_presentation', { filename: 'Deck.pptx', slides: [{ layout: 'image', image_path: dotenv }] }],
  ])('%s is refused', async (name, args) => {
    expect(await text(MAIN, name, args)).toMatch(/sensitive-files block list/);
  });
});
