// The range to use when the caller named none: the spreadsheet's first tab, whatever the owner (or their
// language) called it.

import { googleRead } from './client.js';

const SHEETS_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export const NO_FIRST_TAB = 'Error: the name of the first tab could not be read, so nothing was read or written. Try again, or pass `range` with the tab name.';

/** The first tab's title, quoted for A1 notation (each ' doubled); null when it cannot be read. */
export async function firstTabRange(
  spreadsheetId: string,
  agentId: string,
  agentName: string,
  slot: string,
): Promise<string | null> {
  try {
    const result = await googleRead(
      `${SHEETS_BASE}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title`,
      agentId, agentName, 'sheets_first_tab', { spreadsheetId }, slot,
    );
    const title = (result.data as { sheets?: Array<{ properties?: { title?: string } }> } | null)?.sheets?.[0]?.properties?.title;
    if (result.ok && typeof title === 'string' && title.length > 0) return `'${title.replace(/'/g, "''")}'`;
  } catch { /* unread: the caller says so */ }
  return null;
}
