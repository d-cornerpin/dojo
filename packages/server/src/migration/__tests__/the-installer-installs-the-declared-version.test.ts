// The version a technique declares is the one that is installed.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ all: () => techniques }) }) }));

import { runInstaller, techniques } from './an-installer-run.js';

describe('the dependency installer', () => {
  it('installs the declared version with every package tool', () => {
    const { output } = runInstaller([{ name: 'Pinned', manifest: { language_packages: [
      { manager: 'npm', package: '@scope/a', version: '1.2.0' },
      { manager: 'pip', package: 'b', version: '2.0' },
      { manager: 'gem', package: 'c', version: '3.0' },
      { manager: 'cargo', package: 'd', version: '4.0.1' },
      { manager: 'go', package: 'example.com/e', version: 'v5.0.0' },
      { manager: 'go', package: 'example.com/f' },
      { manager: 'npm', package: 'g@7', version: '8' },
    ] } }]);
    for (const ran of ['npm install -g @scope/a@1.2.0', 'pip3 install b==2.0', 'gem install c -v 3.0',
      'cargo install d@4.0.1', 'go install example.com/e@v5.0.0', 'go install example.com/f@latest', 'npm install -g g@7']) {
      expect(output).toContain(`ran ${ran}\n`);
    }
  });

  it('takes a word or an operator for what it asks, never as part of the number', () => {
    const declared = [
      ['pip', 'a', 'latest'], ['pip', 'b', '==2.1.0'], ['pip', 'c', '~=2.1'], ['gem', 'd', 'v3.0'],
      ['cargo', 'e', 'stable'], ['go', 'example.com/f', '5.0.0'], ['pip', 'g', '2.x'], ['npm', 'h', '~1.2'],
      ['cargo', 'i', '4.0'], ['go', 'example.com/j', '5'],
      ['pip', 'git+https://example.com/k', '2.0'], ['npm', 'owner/l', '1.0.0'],
    ] as const;
    const { status, output } = runInstaller([{ name: 'Loose', manifest: { language_packages:
      declared.map(([manager, name, version]) => ({ manager, package: name, version })) } }]);
    for (const ran of ['pip3 install a', 'pip3 install b==2.1.0', 'pip3 install c', 'gem install d -v 3.0',
      'cargo install e', 'go install example.com/f@v5.0.0', 'pip3 install g', 'npm install -g h@~1.2',
      'cargo install i@~4.0', 'go install example.com/j@v5',
      'pip3 install git+https://example.com/k', 'npm install -g owner/l']) {
      expect(output).toContain(`ran ${ran}\n`);
    }
    expect(status).toBe(0);
  });
});
