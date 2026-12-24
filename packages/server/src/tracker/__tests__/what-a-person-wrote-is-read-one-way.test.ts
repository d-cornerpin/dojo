import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));

import { runMigrations } from '../../db/migrations.js';
import { anchoredWords } from '../../services/channel-safe-senders.js';
import { personWords } from '../owner-words.js';
import { inboundIMessageText, voicemailNoticeContent } from '../../tools/inbound-fences.js';

const AGENT = 'agent-sw';
let tmpDir: string;
let contactRow: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-words-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Sw', 'idle')").run(AGENT);
  mockDb.current.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
  mockDb.current.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('imessage_approved_senders', JSON.stringify([
    { address: '+15550001111', name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' },
  ]));
  contactRow = '[SOURCE: IMESSAGE FROM Coordinator] ' + inboundIMessageText(false, 'Coordinator', 'the shoot moved up');
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('what a person wrote is read one way', () => {
  it('a mail row reads as From, Subject and the snippet', () => {
    expect(personWords({
      channel: 'email',
      content: 'any notice text',
      inbound_meta: JSON.stringify({ channel: 'email', sender: 'office@example.com', emailSubject: 'Film permit', emailSnippet: 'The permit is for 20 March.' }),
    })).toBe('From: office@example.com\nSubject: Film permit\nThe permit is for 20 March.');
  });

  it('a mail row stored before the snippet was kept reads its body from the notice', () => {
    expect(personWords({
      channel: 'email',
      content: 'From: office@example.com\nSubject: Re: update\nDate: Sat, 12 Dec 2026\nPreview: The permit is for 20 March.\nMessage ID: <1@mail.example.com>\n',
      inbound_meta: JSON.stringify({ channel: 'email', sender: 'office@example.com', emailSubject: 'Re: update' }),
    })).toBe('From: office@example.com\nSubject: Re: update\nThe permit is for 20 March.');
  });

  it('a mail row with no snippet and no notice preview reads as From and Subject alone', () => {
    expect(personWords({
      channel: 'email',
      content: 'From: office@example.com\nSubject: Re: update\nDate: Sat, 12 Dec 2026\nMessage ID: <2@mail.example.com>\n',
      inbound_meta: JSON.stringify({ channel: 'email', sender: 'office@example.com', emailSubject: 'Re: update' }),
    })).toBe('From: office@example.com\nSubject: Re: update');
  });

  it("a contact's text reads as the words inside its fence", () => {
    expect(personWords({
      channel: 'imessage',
      content: '[SOURCE: IMESSAGE FROM Coordinator] ' + inboundIMessageText(false, 'Coordinator', 'the shoot moved up'),
      inbound_meta: null,
    })).toBe('the shoot moved up');
  });

  it("the owner's dashboard row reads as its content", () => {
    expect(personWords({ channel: 'dashboard', content: 'book the dentist', inbound_meta: null })).toBe('book the dentist');
  });

  it("the owner's voicemail reads as what they said", () => {
    const content = voicemailNoticeContent('Owner', '+15550009999', '+15550003333', 'Book the dentist.', 'CA1', 'owner');
    expect(personWords({ channel: 'phone', content, inbound_meta: null })).toBe('Book the dentist.');
  });

  it("the owner's text ingested late reads as what they wrote", () => {
    const content = '[Delivered late: sent 2026-03-01T09:00:00.000Z, ingested when this Mac reconnected.] [SOURCE: IMESSAGE FROM Owner] book the dentist';
    expect(personWords({ channel: 'imessage', content, inbound_meta: null })).toBe('book the dentist');
  });

  it('an outbound call keeps why the agent called', () => {
    expect(personWords({
      channel: 'phone',
      content: '[SOURCE: PHONE CALL FROM Owner]\n\nHello?\n\nCall SID: CA1\nTo: +15550009999\nDirection: outbound\nTheir Name: Owner\nPurpose: Shoot date decision\nCallback: +15550003333',
      inbound_meta: null,
    })).toBe('Hello?\nPurpose: Shoot date decision');
  });

  it('an inbound call with an empty purpose reads as the transcript alone', () => {
    expect(personWords({
      channel: 'phone',
      content: '[SOURCE: PHONE CALL FROM Owner]\n\nHello?\n\nCall SID: CA1\nTo: +15550009999\nDirection: inbound\nTheir Name: Owner\nPurpose:\nCallback: +15550003333',
      inbound_meta: null,
    })).toBe('Hello?');
  });

  it('an outbound call with an empty purpose reads as the transcript alone', () => {
    expect(personWords({
      channel: 'phone',
      content: '[SOURCE: PHONE CALL FROM Owner]\n\nHello?\n\nCall SID: CA1\nTo: +15550009999\nDirection: outbound\nTheir Name: Owner\nPurpose: \nCallback: +15550003333',
      inbound_meta: null,
    })).toBe('Hello?');
  });

  it('anchoredWords: a listed sender carries their saved name and description in front of their words', () => {
    expect(anchoredWords({
      channel: 'imessage', content: contactRow, inbound_meta: null, sender_id: '+15550001111',
    })).toBe('Coordinator, spring campaign\nthe shoot moved up');
  });

  it('anchoredWords: a sender on no list carries only their words', () => {
    expect(anchoredWords({
      channel: 'imessage', content: contactRow, inbound_meta: null, sender_id: '+15550007777',
    })).toBe('the shoot moved up');
  });
});
