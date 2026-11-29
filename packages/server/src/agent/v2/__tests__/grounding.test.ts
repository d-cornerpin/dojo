// The denial reading: "not yet" said after a receipted send. The denial
// detector is deliberately generous (the durable receipt ledger is the true gate in
// the loop), so these pin the TEXT shapes it must and must not treat as a denial.

import { describe, it, expect } from 'vitest';
import { detectDeliveryDenial } from '../classifiers/grounding.js';

describe('detectDeliveryDenial (denial direction)', () => {
  it('fires on "Not yet, sending now." with a delivery word present', () => {
    const r = detectDeliveryDenial({ responseText: 'Not yet, sending now.' });
    expect(r.denied).toBe(true);
  });

  it('fires on a negated past delivery and captures the named recipient', () => {
    const r = detectDeliveryDenial({ responseText: `Haven't sent it to Envoy yet.` });
    expect(r.denied).toBe(true);
    expect(r.recipient).toBe('Envoy');
  });

  it('fires on "still need to send it" with no named recipient', () => {
    const r = detectDeliveryDenial({ responseText: 'Still need to send that over.' });
    expect(r.denied).toBe(true);
    expect(r.recipient).toBeNull();
  });

  it('does NOT fire on a bare "not yet" with no delivery context', () => {
    expect(detectDeliveryDenial({ responseText: "I haven't decided yet." }).denied).toBe(false);
    expect(detectDeliveryDenial({ responseText: 'Not yet sure what you mean.' }).denied).toBe(false);
  });

  it('does NOT fire on a promise to send later', () => {
    expect(detectDeliveryDenial({ responseText: "I'll text you the short list as soon as she's back." }).denied).toBe(false);
    expect(detectDeliveryDenial({ responseText: 'I will send the notes once they are ready.' }).denied).toBe(false);
  });

  it('does NOT fire on an ordinary confirmation', () => {
    expect(detectDeliveryDenial({ responseText: 'All set, let me know if you need anything else.' }).denied).toBe(false);
  });
});
