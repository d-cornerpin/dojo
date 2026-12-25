// The stage's surroundings, stubbed: no socket, no orb engine, the primary agent, nothing docked.
import { vi } from 'vitest';

export const orb = {
  setAlert: vi.fn(), setNoteGlyph: vi.fn(), setEmotion: vi.fn(), setRest: vi.fn(), pulse: vi.fn(), resize: vi.fn(), setHue: vi.fn(),
  setState: vi.fn(), setEnv: vi.fn(), startTask: vi.fn(), endTask: vi.fn(),
};
export const socket = { useWebSocket: () => ({ subscribe: () => () => {} }) };
export const orbProvider = { useDojoOrb: () => orb };
export const activeAgent = { useActiveAgent: () => ({ agentId: 'a', agentName: 'Desk', primaryName: 'Desk', isPrimary: true, activeHue: null, selectAgent: () => {} }) };
export const dock = {
  isMediaDock: () => false,
  useRightDock: () => ({ dock: null, collapsed: null, width: 0, height: 0 }),
};
