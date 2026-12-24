// Only iMessage carries files: on an SMS turn the agent is told a shown file stayed in the dashboard, never that it arrived.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from '../../../../tools/__tests__/scratch-dojo.js';

vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('no-files', { 'photo.png': 'pixels' });
const { getDb } = await import('../../../../../db/connection.js');
const { openTurnContext } = await import('../../../../turn-context.js');
const { surfaceStrandedAttachments } = await import('../stranded-attachments.js');

describe('a file shown on an SMS turn', () => {
  it('is said to stay in the dashboard, by the tool and by the end-of-turn notice', async () => {
    fs.mkdirSync(path.join(home, '.dojo'), { recursive: true });
    const turnCtx = openTurnContext(MAIN);
    turnCtx.address = { kind: 'person', deliveryChannel: 'sms' } as never;
    const out = await text(MAIN, 'show_to_user', { file_paths: [path.join(home, 'photo.png')] });
    expect(out).toContain('goes by SMS, which carries no files');

    await surfaceStrandedAttachments({ lastAssistantTextForIM: null } as never, {
      agentId: MAIN, turnNumber: 1, turnCtx, counterparty: { kind: 'user' }, broadcast: () => {}, noteTerminalAnswer: () => {},
    } as never);
    const rows = getDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND content LIKE '%File delivery%'").all(MAIN);
    const notices = JSON.stringify(rows);
    expect(notices).toContain('were posted in the dashboard chat');
    expect(notices).toContain('carries no files');
    expect(notices).not.toContain('delivered to the person');
  });
});
