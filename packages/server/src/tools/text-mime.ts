/** Whether a file of this MIME type can be handed to a model as text: text/*, and the named formats under any
 *  top type or as a +suffix. The format ends the type: an Office type spells "openxmlformats" and is a zip. */
export const isTextMime = (mimeType: string): boolean =>
  /^text\/|[/+](x-)?(json|ndjson|jsonl|xml|csv|javascript|ecmascript|yaml|toml)$/.test(mimeType.split(';')[0].trim().toLowerCase());
