// Enter through the production action queue. Tests for dispatch itself use scratchDojo.
import { withBrowserCall, executeLive, closeLive, liveBrowser } from '../browser/live.js';
export { closeLive as closeSession, liveBrowser };
export async function executeWebBrowse(agentId: string, args: Record<string, unknown>) {
  const result = await withBrowserCall(agentId, 'test', async () => ({
    name: 'web_browse',
    toolCallId: 'test',
    ...(await executeLive(agentId, args, false)),
  }));
  return result.content;
}
