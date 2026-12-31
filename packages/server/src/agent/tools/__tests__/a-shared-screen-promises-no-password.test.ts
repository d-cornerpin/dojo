// What the agent is told of the live screen is true whether or not the Mac's sign-in is saved: no password is promised.
import { expect, it, vi } from 'vitest';
import { MAIN, scratchDojo } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { text } = await scratchDojo('shared-screen');
const { setConfigValue } = await import('../../../config/config-value.js');
const { toolDefinitions } = await import('../definitions.js');

const TRUTH = /opens by itself when the Mac's sign-in is saved in Settings, Security, and otherwise asks for the screen-sharing \(VNC\) password/;

it('the result and the tool say when a password is asked for, and call none a second factor', async () => {
  setConfigValue('screen_share_enabled', 'true');
  const told = [await text(MAIN, 'screen_broadcast', {}), toolDefinitions.find((t) => t.name === 'screen_broadcast')!.description];
  for (const words of told) {
    expect(words).toMatch(TRUTH);
    expect(words).not.toMatch(/second factor|user enters the screen-sharing/i);
  }
});
