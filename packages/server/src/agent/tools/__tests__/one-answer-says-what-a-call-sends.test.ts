// One answer to "what does this call send to people from its account", for both families' calls.

import { describe, it, expect } from 'vitest';

import { sendsAs } from '../sends-as.js';

const lunch = { title: 'Lunch', start: '2030-01-02T12:00:00', end: '2030-01-02T13:00:00' };

const rows: Array<[string, Record<string, unknown>, string | null]> = [
  ['gmail_send', {}, 'email'],
  ['gmail_reply', {}, 'email'],
  ['gmail_forward', {}, 'email'],
  ['outlook_send', {}, 'email'],
  ['outlook_reply', {}, 'email'],
  ['outlook_forward', {}, 'email'],
  ['calendar_respond_invite', {}, 'meeting reply'],
  ['calendar_respond_invite_ms', {}, 'meeting reply'],
  ['calendar_create', { ...lunch, attendees: ['friend@example.com'] }, 'invitation to the guests'],
  ['calendar_create_ms', { ...lunch, attendees: ['friend@example.com'] }, 'invitation to the guests'],
  ['onedrive_share', { file_id: 'f1', type: 'invite', email: 'friend@example.com' }, 'file invitation'],
  ['teams_send_message', { chat_id: 'c1', message: 'hello' }, 'Teams post'],
  ['teams_send_channel_message', { team_id: 't1', channel_id: 'ch1', message: 'hello' }, 'Teams post'],
];

describe('what a call sends from its account', () => {
  it.each(rows)('%s says %s', (name, args, what) => {
    expect(sendsAs(name, args)).toBe(what);
  });

  it('a Google create that asked not to notify the guests sends nothing', () => {
    expect(sendsAs('calendar_create', { ...lunch, attendees: ['friend@example.com'], notify_guests: false })).toBe(null);
  });

  it('Graph has no notify switch, so the Microsoft create still sends the invitation', () => {
    expect(sendsAs('calendar_create_ms', { ...lunch, attendees: ['friend@example.com'], notify_guests: false })).toBe('invitation to the guests');
  });

  it('a share that only makes a link sends nothing', () => {
    expect(sendsAs('onedrive_share', { file_id: 'f1', type: 'link' })).toBe(null);
  });

  it('an unknown call says null', () => {
    expect(sendsAs('no_such_call', {})).toBe(null);
  });
});
