// Answers "can iMessage work on this Mac, and has the owner been told": the helper's control state, and the one
// notice macOS holding it raises, which a send that works or a rebuild clears.
import { tellOwner, ownerConditionCleared } from '../healer/owner-notices.js';
export const IMSG_CONTROL_KEY = 'dep:imsg-permission'; // the key the old card used, so a row on an upgraded box is not orphaned
const IMSG_STUCK = 'The iMessage helper (imsg) waited for macOS and was stopped, so files sent by iMessage are not going out (texts still go). macOS is most likely waiting for your leave for it to control Messages: at the Mac, look for a request on the screen, or open System Settings, Privacy & Security, Automation, and allow it to control Messages. This notice ends by itself when the next file goes out.';
let imsgControls: boolean | null = null;
export const imsgMayControl = (): boolean => imsgControls !== false;
export function noteImsgSend(err: unknown): void {
  if (err === null) { if (imsgControls !== true) { imsgControls = true; ownerConditionCleared(IMSG_CONTROL_KEY); } return; }
  const text = err instanceof Error ? err.message : String(err);
  if (!/timed out after|-1743\b|not authori[sz]ed to send apple events/i.test(text)) return;
  imsgControls = false; tellOwner(IMSG_CONTROL_KEY, IMSG_STUCK);
}
export function imsgRebuilt(): void { imsgControls = null; ownerConditionCleared(IMSG_CONTROL_KEY); }