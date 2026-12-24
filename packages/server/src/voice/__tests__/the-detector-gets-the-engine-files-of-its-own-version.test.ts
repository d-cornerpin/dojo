// The page's speech detector is served the engine files of the onnxruntime-web that vad-web itself runs.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { voiceAssetsRouter } from '../voice-assets.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const fromVad = createRequire(path.join(root, 'node_modules/@ricky0123/vad-web/package.json'));

describe("the speech detector's engine files", () => {
  it('come from the copy vad-web resolves', async () => {
    for (const name of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
      const res = await voiceAssetsRouter.request(`/ort/${name}`);
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(fs.readFileSync(fromVad.resolve(`onnxruntime-web/${name}`)))).toBe(true);
    }
  });
});
