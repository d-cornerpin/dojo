/** One text field of a row's stored routing record, or null when absent or unreadable. */
export function inboundMetaText(inboundMeta: string | null | undefined, key: 'senderName' | 'emailAccount'): string | null {
  try {
    const v = inboundMeta ? (JSON.parse(inboundMeta) as Record<string, unknown>)[key] : undefined;
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  } catch { /* an unreadable record: nothing */ }
  return null;
}
/** A Teams row's stored sender display name wins; older or other rows keep the parsed SOURCE label. */
export function inboundSenderName(inboundMeta: string | null | undefined, parsed: string | null): string | null { return inboundMetaText(inboundMeta, 'senderName') ?? parsed; }
