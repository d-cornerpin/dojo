// share_publicly puts online what the page loads or links, never what sits in a comment, and names each file it copied.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { home, text } = await scratchDojo('shared-page-comments', {
  'private/salary.pdf': 'private', 'private/old.pdf': 'private',
  'report/chart.png': 'png', 'report/styled.png': 'png',
});

describe('a shared page', () => {
  it('leaves a commented-out link and its path behind, and says which files went', async () => {
    const page = path.join(home, 'report', 'page.html');
    fs.writeFileSync(page, `<html><head><style><!-- body { background: url(styled.png) } --></style></head>
<body><!-- <a href="${home}/private/salary.pdf">pay</a> --><img src="chart.png">
<!-- <a href="${home}/private/old.pdf">never closed</a></body></html>`);
    const out = await text(MAIN, 'share_publicly', { source_path: page });
    expect(out).toContain('2 copied');
    expect(out).toContain(path.join(home, 'report', 'chart.png'));
    expect(out).toContain(path.join(home, 'report', 'styled.png'));
    const shared = path.join(home, '.dojo', 'out', /\/share\/([^/]+)\//.exec(out)![1]!);
    expect(fs.readdirSync(shared).sort()).toEqual(['chart.png', 'page.html', 'styled.png']);
    expect(fs.readFileSync(path.join(shared, 'page.html'), 'utf8')).not.toContain('private');
  });
});
