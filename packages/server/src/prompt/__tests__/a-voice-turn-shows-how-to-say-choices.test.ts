// The voice block teaches the choice shape the rules already give: options to choose from are spoken as
// first, second, third. A phone turn is coached by the phone block instead, so it gets no voice conduct.
import { describe, it, expect, vi } from 'vitest';

// Only the saved voice settings are mocked: they pick the engine whose addendum follows the base block.
vi.mock('../../voice/voice-settings.js', () => ({
  loadVoiceSettings: () => ({ ttsEngine: 'local' }),
}));

const { renderVoiceConduct } = await import('../assembler.js');

describe('a voice turn shows how to say choices', () => {
  it('a voice turn says options to choose from are spoken as first, second, third', () => {
    const text = renderVoiceConduct('voice', { latestUserSource: 'voice' });
    expect(text).toContain('first, second, third');
  });

  it('a phone turn gets no voice conduct', () => {
    expect(renderVoiceConduct('phone', { latestUserSource: 'voice' })).toBeNull();
  });
});