// Gmail's message payload is a tree of MIME parts. An attachment is a part, at any depth, with a
// non-empty `filename` and either inline data (small) or an `attachmentId` that needs a separate fetch.

export type GmailMessagePart = {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailMessagePart[];
};

/** A header's value by name; mail header names have no fixed case. */
export const gmailHeader = (headers: GmailMessagePart['headers'], name: string): string | undefined =>
  headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

export function collectAttachmentParts(part: GmailMessagePart, out: GmailMessagePart[]): void {
  if (part.filename && part.filename.length > 0 && (part.body?.attachmentId || part.body?.data)) {
    out.push(part);
  }
  if (part.parts) {
    for (const child of part.parts) collectAttachmentParts(child, out);
  }
}

/** Every filed part of a message, the ones a forward would carry. */
export function attachmentParts(payload: GmailMessagePart | undefined): GmailMessagePart[] {
  const all: GmailMessagePart[] = [];
  if (payload) collectAttachmentParts(payload, all);
  return all;
}

/** The line under a listed attachment: its id, or that bytes held inside the message have none. */
export const attachmentIdLine = (part: GmailMessagePart): string => part.body?.attachmentId
  ? `attachment_id: ${part.body.attachmentId}`
  : 'no attachment_id: it sits inside the message and cannot be downloaded (a forward includes it)';
