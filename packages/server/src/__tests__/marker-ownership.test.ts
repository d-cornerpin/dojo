// @dojo/shared owns every engine marker: each marker's exports must exist there,
// every allowlisted copy is a dashboard file, and the SQL display_kind CHECK equals the shared list.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PKGS = path.join(__dirname, '..', '..', '..');

// pattern matches only quoted-literal and escaped-regex shapes, so prose naming a marker never trips it.
interface Marker {
  name: string;
  owner: string;
  pattern: RegExp;
  // The owner exports that are this marker; the test asserts each symbol exists.
  exports: string[];
  /** file -> why it survives, and which task removes it. */
  allow: Record<string, string>;
}

const OWNER = 'shared/src/visibility.ts';

const MARKERS: Marker[] = [
  {
    name: 'the silent-turn close marker',
    owner: OWNER,
    exports: ['NO_REPLY_CLOSED_MARKER', 'isNoReplyClosedMarker'],
    // The marker appears with both comma and dash forms, so the pattern must match both.
    pattern: /Agent ended turn without replying\s*[,—]/,
    allow: {},
  },
  {
    name: 'the [no-reply] sentinel regex',
    owner: OWNER,
    exports: ['NO_REPLY_BARE_RE', 'NO_REPLY_TAIL_RE', 'isBareNoReplySentinel', 'stripNoReplySentinel'],
    // Only the escaped form is matched: prompt copy writes the sentinel plainly and must stay untouched.
    pattern: /\\\[no-reply\\\]/,
    allow: {},
  },
  {
    name: 'the orb mood marker regex',
    owner: OWNER,
    exports: ['parseMoodMarker', 'stripMoodMarker'],
    pattern: /\\\(\\\(\\s\*mood/,
    allow: {
      'dashboard/src/lib/voice-markers.ts':
        'parseMoodMarker + MOOD_MARKER_RE, still the orb\'s own reader. SWEEP-E re-points it ' +
        'to the shared helper and to the `mood` COLUMN the writer now fills.',
    },
  },
  {
    name: 'the working-note prefixes',
    owner: OWNER,
    exports: ['WORKING_NOTE_PREFIX', 'INTERNAL_WORKING_NOTE_PREFIX', 'parseWorkingNote'],
    pattern: /['"`]\[working-note(:internal)?\] /,
    allow: {},
  },
  {
    name: 'the owner-alert allowlist',
    owner: OWNER,
    exports: ['OWNER_ALERT_HEADS_UP_PREFIX', 'OWNER_ALERT_PROJECT_ATTENTION_PREFIX', 'OWNER_ALERT_SYSTEM_PREFIXES', 'isOwnerAlertSystemNote'],
    pattern: /['"`](Heads up:|\[tracker:project_needs_attention\])/,
    allow: {},
  },
  {
    name: 'the New Session divider literal',
    owner: OWNER,
    exports: ['NEW_SESSION_DIVIDER', 'NEW_SESSION_DIVIDER_LABEL'],
    pattern: /['"`]── New Session ──/,
    allow: {},
  },
  {
    name: 'the outbound routing marker',
    owner: OWNER,
    exports: ['formatRoutingMarker', 'parseOutboundRouting'],
    pattern: /['"`]\[Reply routed via \$\{/,
    allow: {},
  },
  {
    name: 'the divider shape',
    owner: OWNER,
    exports: ['formatDivider', 'parseDivider'],
    // A template that BUILDS "── … ──". `formatDivider` is the only one allowed to.
    pattern: /['"`]── \$\{/,
    allow: {},
  },
];

describe('marker ownership — one matcher per marker (17 §C5)', () => {

  for (const m of MARKERS) {

    it(`${m.name}: the owner exports it (${m.exports.join(', ')})`, async () => {
      const shared = await import('@dojo/shared') as Record<string, unknown>;
      for (const sym of m.exports) {
        expect(shared[sym], `@dojo/shared does not export ${sym}`).toBeDefined();
      }
    });
  }

  it('the allowlist is SWEEP-E\'s, and every entry says so', () => {
    const entries = MARKERS.flatMap((m) => Object.entries(m.allow));
    expect(entries.length).toBeGreaterThan(0);
    for (const [file, reason] of entries) {
      expect(file.startsWith('dashboard/'), `${file} is not a dashboard file`).toBe(true);
      expect(reason).toMatch(/SWEEP-E/);
    }
  });
});

// SQL cannot import DISPLAY_KINDS, so this asserts the migration's CHECK lists exactly the shared values.

describe('the display_kind enum has one meaning in two languages', () => {
  it('migration 132\'s CHECK lists exactly DISPLAY_KINDS', async () => {
    const { DISPLAY_KINDS } = await import('@dojo/shared');
    const sql = fs.readFileSync(
      path.join(PKGS, 'server/src/db/migrations/132_messages_display_kind_check.sql'), 'utf8',
    );
    const block = sql.match(/CHECK \(display_kind IN \(([\s\S]*?)\)\)/);
    expect(block, 'migration 132 no longer declares the CHECK').toBeTruthy();
    const inSql = [...block![1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    expect(inSql).toEqual([...DISPLAY_KINDS].sort());
  });
});
