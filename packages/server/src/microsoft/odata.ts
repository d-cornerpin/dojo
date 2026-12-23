// The two pure string builders behind Graph's query and path values: escaping only, no request and no clock.

/**
 * Escape a query for Graph's OData `$search="..."` quoted string. An unescaped `"` closes the wrapper
 * early, so subject:"Weekly Brief - Monday" leaves a bare `-` as an invalid NOT operator. Backslash-escape
 * `\` first (so the added escapes are not re-escaped), then `"`. Runs before encodeURIComponent so both
 * survive it.
 */
export function escapeGraphSearch(q: string): string {
  return q.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** A value placed inside a single-quoted OData string: the apostrophe is written twice, then the text is URL-encoded. */
export function odataQuoted(value: string): string {
  return encodeURIComponent(value.replace(/'/g, "''"));
}
