// Returns the words a message row holds: its text when not NULL, else the string decoded from its attributedBody blob, else empty.
export function messageWords(text: string | null, attributedBody: Buffer | null): string {
  if (text !== null) return text;
  if (attributedBody === null) return '';
  try {
    const start = attributedBody.indexOf('NSString', 'latin1');
    const plus = start < 0 ? -1 : attributedBody.indexOf(0x2b, start + 8);
    if (plus < 0) return '';
    let at = plus + 1;
    if (at >= attributedBody.length) return '';
    const marker = attributedBody[at];
    let length: number;
    if (marker < 0x80) {
      length = marker;
      at += 1;
    } else if (marker === 0x81 || marker === 0x82) {
      const bytes = marker === 0x81 ? 2 : 4;
      length = attributedBody.readUIntLE(at + 1, bytes);
      at += bytes + 1;
    } else {
      return '';
    }
    if (at + length > attributedBody.length) return '';
    return attributedBody.toString('utf8', at, at + length);
  } catch {
    return '';
  }
}
