// An SVG ask arrives as one chat message: the PNG preview as a picture and the SVG as an "Open in canvas" chip,
// served only by the guarded download door; the agent is told where both files are saved.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
const notice = vi.hoisted(() => vi.fn((_o: { brief: string }) => null));

vi.mock('../../../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getProviderCredential: () => 'test-key' }));
vi.mock('../../../effects/fs.js', async () => await import('node:fs'));
vi.mock('../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../turn-context.js', () => ({ turnContext: () => undefined }));
vi.mock('../../../../work/ask-settlement.js', () => ({ settleAskOnJobEnded: vi.fn(), settleAskOnAsyncResult: vi.fn() }));
vi.mock('../../../agent-notice.js', () => ({ postAgentNotice: notice }));
vi.mock('../../../../services/image-gen-model.js', () => ({ getEffectiveImageGenModel: () => ({ modelId: 'm-g', providerId: 'g', source: 'configured' }) }));

import { runMigrations } from '../../../../db/migrations.js';
import { uploadRouter } from '../../../../gateway/routes/upload.js';
import { mediaHandlers } from '../media.js';
import { PNG, SVG, SEED_PICTURE_MODELS, scriptFetch, googleAnswer } from '../../../../services/__tests__/scripted-picture-provider.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); mockDb.current.exec(SEED_PICTURE_MODELS); });
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); });

describe('an svg is delivered as a preview and a canvas file', () => {
  it('one message, a canvas chip on the guarded door and a picture, both paths told to the agent', async () => {
    scriptFetch(() => googleAnswer([{ mimeType: 'image/svg+xml', bytes: SVG }, { mimeType: 'image/png', bytes: PNG }]));
    await mediaHandlers.image_create({ agentId: 'a1', name: 'image_create', args: { description: 'a fox logo', title: 'fox logo', format: 'svg' }, callId: 'c', toolCall: {} as never });
    await vi.waitFor(() => expect(notice).toHaveBeenCalled(), { timeout: 5000 });

    const rows = mockDb.current!.prepare("SELECT attachments FROM messages WHERE role = 'assistant'").all() as Array<{ attachments: string }>;
    expect(rows).toHaveLength(1);
    const [svg, png] = JSON.parse(rows[0].attachments) as Array<Record<string, unknown>>;
    expect(svg).toMatchObject({ mimeType: 'image/svg+xml', category: 'text', openInCanvas: true, filename: expect.stringMatching(/^fox-logo-.{8}\.svg$/) });
    expect(png).toMatchObject({ mimeType: 'image/png', category: 'image', filename: expect.stringMatching(/^fox-logo-.{8}-2\.png$/) });
    expect(png.openInCanvas).toBeUndefined();
    expect(mockDb.current!.prepare('SELECT mime_type FROM shared_files WHERE id = ?').get(svg.fileId)).toEqual({ mime_type: 'image/svg+xml' });

    const brief = notice.mock.calls[0][0].brief;
    expect(brief).toContain(`${svg.path} (SVG file, shown as an Open in canvas chip)`);
    expect(brief).toContain(`${png.path} (PNG picture)`);
    expect(brief).toContain("pass a picture's path (for an SVG, its PNG preview) in image_create inputs");

    const res = await uploadRouter.request(`/download/${svg.fileId}?inline=1`);
    expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
  });
});
