import { describe, it, expect, vi } from 'vitest';

vi.mock('../../config/platform.js', () => ({
  isPrimaryAgent: (id: string) => id === 'primary',
  isPMAgent: () => false,
  isTrainerAgent: () => false,
  isHealerAgent: () => false,
  isDreamerAgent: () => false,
  getOwnerName: () => 'TestUser',
  getPrimaryAgentId: () => 'primary',
  getPrimaryAgentName: () => 'Primary',
  getPMAgentId: () => 'pm',
  getPMAgentName: () => 'PM',
  getTrainerAgentId: () => 'trainer',
  getTrainerAgentName: () => 'Trainer',
  getHealerAgentId: () => 'healer',
  getHealerAgentName: () => 'Healer',
}));

import { renderMessageSources } from '../assembler.js';

describe('the mail rules leave the agent own mailbox to its notice', () => {
  const text = renderMessageSources(true);

  it('mail to the agent own mailbox follows its own sentence', () => {
    expect(text).toContain('[EMAIL TO YOUR MAILBOX]');
    expect(text).toMatch(/follow that sentence/i);
  });

  it('the do-nothing default belongs to the owner inbox notice', () => {
    expect(text).toMatch(/\[MAILBOX EVENT\][^\n]*Two flavors/);
  });

  it('the reply route is not restated', () => {
    expect(text).not.toContain('auto-routes');
  });
});
