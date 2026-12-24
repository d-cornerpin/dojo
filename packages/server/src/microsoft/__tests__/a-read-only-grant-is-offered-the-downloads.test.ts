// A download changes nothing in the account, so a read grant is enough for it; every other tool here needs full.

import { describe, it, expect } from 'vitest';

import { levelAllows } from '../../agent/access/workspace.js';
import { microsoftWriteToolDefinitions } from '../tools-write.js';

const offered = microsoftWriteToolDefinitions.filter((d) => levelAllows('read', d)).map((d) => d.name);

describe('the Microsoft tools a read grant is offered from the write list', () => {
  it('are the three downloads, for either account', () => {
    const downloads = ['outlook_download_attachment', 'teams_download_attachment', 'onedrive_download'];
    expect(offered.sort()).toEqual([...downloads, ...downloads.map((n) => `user_${n}`)].sort());
  });
});
