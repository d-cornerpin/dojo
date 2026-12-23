// The text of a tool result: a string as is, or the text parts of an array of content blocks.
export const toolResultText = (raw: unknown): string => {
  if (typeof raw === 'string') return raw;
  if (!Array.isArray(raw)) return JSON.stringify(raw);
  return (raw as Array<Record<string, unknown>>)
    .map((b) => {
      if (b.type === 'text') return b.text as string;
      if (b.type === 'image') return imageLine(b.source);
      if (b.type === 'document') return `[PDF: ${(b.title as string) ?? 'document'}]`;
      return '';
    })
    .filter(Boolean)
    .join('\n');
};

// A picture the agent kept is a reference to its file: the chip names the file, not a vague vision claim.
const imageLine = (source: unknown): string => {
  const src = source as Record<string, unknown> | undefined;
  if (src?.type !== 'path') return '[Image content, visible to model via vision]';
  const name = String(src.path ?? '').split('/').pop() ?? '';
  const parts: string[] = [`[Picture: ${name}`];
  if (typeof src.width === 'number' && typeof src.height === 'number') parts.push(`${src.width}x${src.height}`);
  if (typeof src.bytes === 'number') parts.push(`${Math.round(src.bytes / 1024)} KB`);
  return `${parts.join(', ')}]`;
};
