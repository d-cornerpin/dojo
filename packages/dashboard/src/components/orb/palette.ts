export type Ink = (hex: string) => string;

// Shift the source palette around the color wheel before painting. Retain
// each stop's chroma, lightness and alpha, including the violet in the fibres.
export function palette(degrees: number): Ink {
  if (!degrees) return hex => hex;
  const cache = new Map<string, string>();
  return hex => {
    const cached = cache.get(hex);
    if (cached) return cached;
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    const low = Math.min(r, g, b), high = Math.max(r, g, b), span = high - low;
    if (!span) return hex;
    const sector = high === r ? (g - b) / span
      : high === g ? 2 + (b - r) / span : 4 + (r - g) / span;
    const hue = sector + degrees / 60;
    const channels = [5, 3, 1].map(offset => {
      const k = (hue + offset + 18) % 6;
      const value = high - span * Math.max(0, Math.min(k, 4 - k, 1));
      const neutral = .27 * r + .58 * g + .15 * b;
      const mix = .26 * Math.min(1, Math.abs(degrees) / 55);
      return Math.round(value * (1 - mix) + neutral * mix).toString(16).padStart(2, '0');
    });
    const result = '#' + channels.join('') + hex.slice(7);
    cache.set(hex, result);
    return result;
  };
}
