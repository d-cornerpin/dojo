// @dojo/shared carries every engine marker: each marker's exports must exist there,
// and the SQL display_kind CHECK equals the shared list.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PKGS = path.join(__dirname, '..', '..', '..');

interface Marker {
  name: string;
  // The shared exports that are this marker; the test asserts each symbol exists.
  exports: string[];
}

const MARKERS: Marker[] = [
  {
    name: 'the silent-turn close marker',
    exports: ['NO_REPLY_CLOSED_MARKER', 'isNoReplyClosedMarker'],
  },
  {
    name: 'the [no-reply] sentinel regex',
    exports: ['NO_REPLY_BARE_RE', 'NO_REPLY_TAIL_RE', 'isBareNoReplySentinel', 'stripNoReplySentinel'],
  },
  {
    name: 'the orb mood marker regex',
    exports: ['parseMoodMarker', 'stripMoodMarker'],
  },
  {
    name: 'the working-note prefixes',
    exports: ['WORKING_NOTE_PREFIX', 'INTERNAL_WORKING_NOTE_PREFIX', 'parseWorkingNote'],
  },
  {
    name: 'the owner-alert allowlist',
    exports: ['OWNER_ALERT_HEADS_UP_PREFIX', 'OWNER_ALERT_PROJECT_ATTENTION_PREFIX', 'OWNER_ALERT_SYSTEM_PREFIXES', 'isOwnerAlertSystemNote'],
  },
  {
    name: 'the New Session divider literal',
    exports: ['NEW_SESSION_DIVIDER', 'NEW_SESSION_DIVIDER_LABEL'],
  },
  {
    name: 'the outbound routing marker',
    exports: ['formatRoutingMarker', 'parseOutboundRouting'],
  },
  {
    name: 'the divider shape',
    exports: ['formatDivider', 'parseDivider'],
  },
];

describe('the shared package exports every marker', () => {
  for (const m of MARKERS) {
    it(`${m.name}: shared exports it (${m.exports.join(', ')})`, async () => {
      const shared = await import('@dojo/shared') as Record<string, unknown>;
      for (const sym of m.exports) {
        expect(shared[sym], `@dojo/shared does not export ${sym}`).toBeDefined();
      }
    });
  }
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
