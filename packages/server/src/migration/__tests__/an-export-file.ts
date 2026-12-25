// A real export file for the import tests: a folder zipped by the exporter's own zip step, then encrypted.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createFinalZip, createZipFromDir } from '../export.js';
import type { ExportManifest } from '@dojo/shared';

export async function makeExportFile(staged: string, password: string, oldHome = '/old/home'): Promise<string> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'export-file-'));
  const inner = path.join(work, 'inner.zip');
  await createZipFromDir(staged, inner);
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256'), iv);
  const payload = Buffer.concat([salt, iv, cipher.update(fs.readFileSync(inner)), cipher.final()]);
  const payloadPath = path.join(work, 'payload.enc');
  fs.writeFileSync(payloadPath, payload);
  const manifest = {
    exported_from: { hostname: 'x', home_directory: oldHome },
    contents: { agents_count: 0, techniques_count: 0, database_size_bytes: 0 },
    checksum: `sha256:${crypto.createHash('sha256').update(payload).digest('hex')}`,
  } as unknown as ExportManifest;
  const out = path.join(work, 'export.zip');
  await createFinalZip(out, manifest, payloadPath);
  return out;
}
