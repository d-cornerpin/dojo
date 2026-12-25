// A reply cut off by the model's output limit is written to a file by the engine, and the model is told where,
// so it adds only the rest. Whole turn through `runV2Turn`.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../loop.js';
import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { artifactDirFor } from '../../manifest.js';
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';

beforeEach(() => { freshDesk(runMigrations); });

const steer = (): string => (db().prepare("SELECT content FROM messages WHERE role = 'system' AND content LIKE '%CUT OFF%'").get() as { content: string }).content;

describe('a reply cut off at the output limit', () => {
  it('is saved by the engine, and the steer names the file and where it stops', async () => {
    const report = `${'The first chapter is about the harbour. '.repeat(200)}The second chapter opens at the`;
    await submitUserMessage(AGENT, 'Write me the report.');
    model.script.push({ content: report, stopReason: 'length' }, { content: 'The report is finished.' });
    await runV2Turn(AGENT);
    const file = path.join(artifactDirFor(AGENT), 'cut-reply.md');
    expect(fs.readFileSync(file, 'utf-8')).toBe(report.slice(0, report.lastIndexOf('.') + 1));
    expect(steer()).toContain(`saved in ${file}`);
    expect(steer()).toContain('about the harbour."');
    expect(steer()).toContain('file_append only the rest');
  });

  it('keeps the indentation of a list and of code, and ends at the last whole line', async () => {
    const whole = '- harbour\n    - north quay\n        - crane\n\n```python\ndef tide():\n    return 1\n';
    await submitUserMessage(AGENT, 'Write me the report.');
    model.script.push({ content: `${whole}    tid`, stopReason: 'length' }, { content: 'The report is finished.' });
    await runV2Turn(AGENT);
    const file = /saved in (.+?) and stops after/.exec(steer())![1];
    expect(fs.readFileSync(file, 'utf-8')).toBe(whole);
  });
});
