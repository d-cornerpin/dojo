// "X must be installed" is checked for a program the check knows, and is the owner's otherwise.
import { describe, it, expect } from 'vitest';
import { classifyManualSteps } from '../step-classify.js';

describe('a step that says a program must be installed', () => {
  it('is done when the program is there and stays an action when it cannot be checked', () => {
    const [known, unknown] = classifyManualSteps(['git must be installed', 'The label printer driver must be installed, Mac only']);
    expect(known).toMatchObject({ bucket: 'automated', detail: 'git present' });
    expect(unknown.bucket).toBe('action');
  });
});
