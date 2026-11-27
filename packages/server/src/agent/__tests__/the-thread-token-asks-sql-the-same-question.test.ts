// The SQL matcher and its SQL twin answer one question: does this token identify a stored thread id?
// The tests check the two agree on every pair, pin each answer, and test the census pattern itself.

import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import {
  a2aThreadShort,
  a2aThreadShortLegacy,
  a2aThreadTokenMatches,
  a2aThreadTokenMatchesSql,
} from '@dojo/shared';

const SRC = path.join(__dirname, '..', '..');

// Blanks comment text with length kept, so prose about a query is not read as the query.
const stripComments = (s: string): string => s
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1: string) => p1 + ' '.repeat(m.length - p1.length));

// Matches a hand-written SQL front slice on a thread-id column; JS slices are pinned per module.
const FRONT_SLICE_SQL = /substr\(\s*(?:\w+\.)?(?:thread_id|a2a_thread_id)\s*,\s*1\s*,\s*8\s*\)/;

// Two named ids share a front eight characters and differ only after; a front slice can't tell them apart.
const NAMED_A = 'thread-a1b2c3d4-first';
const NAMED_B = 'thread-a9z8y7x6-second';
const STORED = [
  NAMED_A,
  NAMED_B,
  'thread-',
  '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0',
  'abcdefgh',
  'short',
  'threadxyz-not-prefixed',
  'thread-thread-doubled',
];

const TOKENS = [
  a2aThreadShort(NAMED_A),
  a2aThreadShortLegacy(NAMED_A),
  a2aThreadShort(NAMED_B),
  a2aThreadShort('0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0'),
  'abcdefgh',
  'thread-t',
  'zzzzzzzz',
];

describe('the thread token asks SQL the same question it asks JavaScript', () => {
  // The SQL twin and the JS matcher agree on every (token, stored id) pair.
  it('the SQL twin and the JS matcher agree on every (token, stored id) pair', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE rows (thread_id TEXT)');
    const ins = db.prepare('INSERT INTO rows (thread_id) VALUES (?)');
    for (const id of STORED) ins.run(id);

    const sql = db.prepare(`SELECT thread_id FROM rows WHERE ${a2aThreadTokenMatchesSql('thread_id')}`);

    const disagreements: string[] = [];
    let pairs = 0;
    for (const token of TOKENS) {
      const hits = new Set((sql.all(token, token) as Array<{ thread_id: string }>).map((r) => r.thread_id));
      for (const id of STORED) {
        pairs++;
        const js = a2aThreadTokenMatches(token, id);
        const inSql = hits.has(id);
        if (js !== inSql) disagreements.push(`token=${token} id=${id}: js=${js} sql=${inSql}`);
      }
    }
    db.close();
    expect(disagreements).toEqual([]);
    expect(pairs, 'the cross product is the whole cross product').toBe(56);
  });

  // What the reader must now resolve and still refuse, as behaviour and not mere agreement.
  it('a CURRENT token resolves its named thread — the false negative t109 created', () => {
    const current = a2aThreadShort(NAMED_A);
    expect(current, 'the token comes off the varying region').toBe('a1b2c3d4');
    // The front slice written out, to show it does not answer the question.
    expect(NAMED_A.slice(0, 8) === current, 'the bare front slice does NOT answer it').toBe(false);
    expect(a2aThreadTokenMatches(current, NAMED_A)).toBe(true);
  });

  it('a LEGACY token still resolves, carrying exactly the information it always did', () => {
    const legacy = a2aThreadShortLegacy(NAMED_A);
    expect(legacy).toBe('thread-a');
    expect(a2aThreadTokenMatches(legacy, NAMED_A), 'history keeps working').toBe(true);
    expect(a2aThreadTokenMatches(legacy, NAMED_B), 'and is no more precise than it ever was').toBe(true);
  });

  it('a current token is precise where the legacy one was not', () => {
    expect(a2aThreadTokenMatches(a2aThreadShort(NAMED_A), NAMED_B)).toBe(false);
    expect(a2aThreadTokenMatches(a2aThreadShort(NAMED_B), NAMED_A)).toBe(false);
  });

  it('and the leading prefix is stripped ONCE, not everywhere', () => {
    // Strips the leading prefix once, matching the JS /^thread-/ anchor.
    expect(a2aThreadShort('thread-thread-doubled')).toBe('thread-d');
  });

  // The census's own controls, so the pattern cannot go quiet.
  describe('the census itself', () => {
    it('catches the SQL front slice, qualified or bare, whitespace or none', () => {
      expect(FRONT_SLICE_SQL.test('WHERE substr(thread_id, 1, 8) = ?')).toBe(true);
      expect(FRONT_SLICE_SQL.test('WHERE substr(r.a2a_thread_id, 1, 8) = ?')).toBe(true);
      expect(FRONT_SLICE_SQL.test('WHERE substr( thread_id , 1 , 8 ) = ?')).toBe(true);
    });

    it('the twin GENERATES a front slice, and that is exactly the point', () => {
      // The twin keeps a front-slice arm so already-issued legacy tokens still resolve.
      const twin = `WHERE ${a2aThreadTokenMatchesSql('thread_id')}`;
      expect(FRONT_SLICE_SQL.test(twin), 'the legacy arm is present, named and argued').toBe(true);
      expect(twin, 'and the SECOND arm is the current form, which is what was missing')
        .toMatch(/LIKE 'thread-%'/);
      expect(twin, 'and it takes the token twice').toMatch(/\?[\s\S]*\?/);
      // the census's corpus is the server tree; the twin's home is not in it
      expect(fs.existsSync(path.join(SRC, '..', '..', 'shared', 'src', 'markers.ts')), 'the home is where it says it is').toBe(true);
    });

    it('does not read PROSE about the old predicate as the old predicate', () => {
      const commented = "// the prior query OR'd in substr(thread_id, 1, 8) = ?\nconst q = 1;";
      expect(FRONT_SLICE_SQL.test(commented), 'raw text trips').toBe(true);
      expect(FRONT_SLICE_SQL.test(stripComments(commented)), 'stripped text does not').toBe(false);
    });

    it('and the stripper blanks comments without changing length', () => {
      const src = '/* a\nb */\nconst x = 1;';
      expect(stripComments(src)).toHaveLength(src.length);
    });
  });
});
