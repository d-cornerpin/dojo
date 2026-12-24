// The Dojo-control descriptions repeat the owner-turn gate's rule (gate-eval.ts): an engine turn
// passes only when the work it serves was asked for by the owner, or serves no one else's request.
import { describe, it, expect } from 'vitest';
import { toolDefinitions } from '../definitions.js';

const desc = (name: string): string => toolDefinitions.find((t) => t.name === name)!.description;

describe('the Dojo-control descriptions match the owner-turn gate', () => {
  it('add_safe_sender does not offer open_book for the owner\'s alternate addresses', () => {
    expect(desc('add_safe_sender')).not.toContain('alternate addresses');
  });

  for (const name of ['tunnel', 'set_user_presence', 'apply_update']) {
    it(`${name} says an engine turn counts only unless it serves someone else's work`, () => {
      expect(desc(name)).toContain('unless it serves work someone else asked for');
      expect(desc(name)).toContain('a phone call or text, and work asked for by one, never runs');
    });
  }
});
