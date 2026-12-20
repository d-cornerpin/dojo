import { describe, it, expect } from 'vitest';
import { officeToolDefinitions } from '../tools-office.js';
import { microsoftWriteToolDefinitions } from '../tools-write.js';

describe('the Office tools do not promise that an edit keeps what others change at the same moment', () => {
  it('no drive_id help says so, and each still explains where the drive id comes from', () => {
    const helps = officeToolDefinitions.flatMap(t => {
      const p = (t.input_schema as { properties?: Record<string, { description?: string }> }).properties?.drive_id;
      return p?.description ? [p.description] : [];
    });
    expect(helps.length).toBeGreaterThan(0);
    for (const h of helps) {
      expect(h).not.toMatch(/same moment/i);
      expect(h).not.toMatch(/others/i);
      expect(h).not.toMatch(/put back/i);
      expect(h).toContain('onedrive_list_shared');
    }
  });

  it('onedrive_download does not say so either', () => {
    const d = microsoftWriteToolDefinitions.find(t => t.name === 'onedrive_download')!;
    expect(d.description).not.toMatch(/same moment/i);
    expect(d.description).not.toMatch(/others/i);
  });
});
