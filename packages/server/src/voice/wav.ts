/** Encode a Float32Array PCM buffer as a 16-bit PCM WAV Buffer. */
export function pcmFloatToWav(pcm: Float32Array, sampleRate: number): Buffer {
  const numSamples = pcm.length;
  const byteRate = sampleRate * 2;
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);  // PCM
  buffer.writeUInt16LE(1, 22);  // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(2, 32);  // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const sample = Math.max(-1, Math.min(1, pcm[i]));
    buffer.writeInt16LE(sample < 0 ? sample * 0x8000 : sample * 0x7FFF, 44 + i * 2);
  }
  return buffer;
}

/** Decode raw 16-bit little-endian PCM into samples in [-1, 1]. */
export function pcm16ToFloat(pcm: Buffer): Float32Array {
  const out = new Float32Array(Math.floor(pcm.length / 2));
  for (let i = 0; i < out.length; i++) {
    const s = pcm.readInt16LE(i * 2);
    out[i] = s < 0 ? s / 0x8000 : s / 0x7FFF;
  }
  return out;
}

/**
 * Decode a WAV buffer into a mono Float32Array in [-1, 1]: 16-bit PCM (what pcmFloatToWav writes) or
 * 32-bit float. Walks the chunk list, so extra chunks before `data` still parse.
 */
export function wavToFloat32(wav: Buffer): Float32Array {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('wavToFloat32: not a RIFF/WAVE file');
  }
  let formatCode = 0;
  let numChannels = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;
  let off = 12;
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4);
    const size = wav.readUInt32LE(off + 4);
    const bodyStart = off + 8;
    if (id === 'fmt ') {
      formatCode = wav.readUInt16LE(bodyStart);
      numChannels = wav.readUInt16LE(bodyStart + 2);
      bitsPerSample = wav.readUInt16LE(bodyStart + 14);
    } else if (id === 'data') {
      dataOffset = bodyStart;
      dataSize = size;
      break;
    }
    // Chunks are padded to an even length per the spec.
    off = bodyStart + size + (size % 2);
  }
  if (dataOffset < 0) throw new Error('wavToFloat32: no data chunk found');
  if (numChannels !== 1) {
    // Voice mode always sends mono; anything else is an upstream misconfiguration, so fail loudly.
    throw new Error(`wavToFloat32: expected mono, got ${numChannels} channels`);
  }
  // 16-bit signed PCM (format 1).
  if (formatCode === 1 && bitsPerSample === 16) {
    return pcm16ToFloat(wav.subarray(dataOffset, dataOffset + dataSize));
  }
  // 32-bit IEEE float (format 3).
  if (formatCode === 3 && bitsPerSample === 32) {
    const samples = dataSize / 4;
    const out = new Float32Array(samples);
    for (let i = 0; i < samples; i++) {
      out[i] = wav.readFloatLE(dataOffset + i * 4);
    }
    return out;
  }
  throw new Error(`wavToFloat32: unsupported format code=${formatCode}, bits=${bitsPerSample}`);
}
