// The voice block carries the whole choices rule the standing instructions give. A phone turn is coached by
// the phone block instead, so it gets no voice conduct.
import { describe, it, expect, vi } from 'vitest';

// Only the saved voice settings are mocked: they pick the engine whose addendum follows the base block.
vi.mock('../../voice/voice-settings.js', () => ({
  loadVoiceSettings: () => ({ ttsEngine: 'local' }),
}));

const { renderVoiceConduct, CHOICES_RULE } = await import('../assembler.js');

describe('a voice turn shows how to say choices', () => {
  it('a voice turn carries the whole choices rule', () => {
    const text = renderVoiceConduct('voice', { latestUserSource: 'voice' });
    expect(text).toContain('first, second, third');
    expect(text).toContain(CHOICES_RULE);
  });

  it('a phone turn gets no voice conduct', () => {
    expect(renderVoiceConduct('phone', { latestUserSource: 'voice' })).toBeNull();
  });
});
