/**
 * Serves VAD + ORT runtime assets from node_modules. The dashboard's voice
 * client points its onnxWASMBasePath / baseAssetPath at /api/voice/assets/...
 * so vite's dev middleware doesn't try to resolve these as importable modules.
 */

import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../logger.js';

const logger = createLogger('voice-assets');

const __filename = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(__filename), '../../../..');

// The detector runs the onnxruntime-web that vad-web resolves, so the engine files come from that copy.
const fromVad = createRequire(path.join(repoRoot, 'node_modules/@ricky0123/vad-web/package.json'));

const ASSET_MAP: Record<string, string> = {
  // VAD
  'vad/vad.worklet.bundle.min.js': 'node_modules/@ricky0123/vad-web/dist/vad.worklet.bundle.min.js',
  'vad/silero_vad_legacy.onnx':    'node_modules/@ricky0123/vad-web/dist/silero_vad_legacy.onnx',
  'vad/silero_vad_v5.onnx':        'node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx',

  // ORT: the two files the detector's wasm build asks for, named as package exports
  'ort/ort-wasm-simd-threaded.mjs':  'onnxruntime-web/ort-wasm-simd-threaded.mjs',
  'ort/ort-wasm-simd-threaded.wasm': 'onnxruntime-web/ort-wasm-simd-threaded.wasm',
};

const MIME: Record<string, string> = {
  '.mjs':  'text/javascript; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
};

export const voiceAssetsRouter = new Hono();

voiceAssetsRouter.get('/:kind/:filename', async (c) => {
  const kind = c.req.param('kind');
  const filename = c.req.param('filename');
  const key = `${kind}/${filename}`;
  const rel = ASSET_MAP[key];
  if (!rel) {
    return c.json({ ok: false, error: `unknown voice asset: ${key}` }, 404);
  }
  const full = kind === 'ort' ? fromVad.resolve(rel) : path.join(repoRoot, rel);
  if (!fs.existsSync(full)) {
    logger.warn('Voice asset missing from node_modules', { full });
    return c.json({ ok: false, error: 'asset not found on disk' }, 404);
  }
  const ext = path.extname(full).toLowerCase();
  const body = fs.readFileSync(full);
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'Cache-Control': 'public, max-age=86400',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
  });
});
