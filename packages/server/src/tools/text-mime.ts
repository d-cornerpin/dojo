/** Whether a drive file of this MIME type can be handed to a model as text. Whole words only: an Office
 *  type spells "openxmlformats" and is a zip. */
export const isTextMime = (mimeType: string): boolean => mimeType.startsWith('text/') || /\b(json|xml|csv)\b/.test(mimeType);
