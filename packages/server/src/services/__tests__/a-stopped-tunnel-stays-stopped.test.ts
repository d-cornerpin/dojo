// A cloudflared that was stopped or replaced can still have log lines in its pipes: they change nothing.

import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';

const children: Array<EventEmitter & { stdout: EventEmitter; stderr: EventEmitter }> = [];
const { sendAlert } = vi.hoisted(() => ({ sendAlert: vi.fn(async () => {}) }));

vi.mock('node:child_process', () => ({
  execSync: () => '',
  spawn: () => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
    children.push(child);
    return child;
  },
}));
vi.mock('../imessage-bridge.js', () => ({ sendAlert }));

import { startTunnel, stopTunnel, getTunnelStatus } from '../tunnel.js';

const say = (child: number, line: string) => children[child].stderr.emit('data', Buffer.from(line));

describe('a stopped tunnel stays stopped', () => {
  it('a late address from a stopped child neither shows as active nor is texted', () => {
    startTunnel('quick', 3999);
    stopTunnel();
    say(0, 'https://old-words-here.trycloudflare.com');
    expect(getTunnelStatus()).toMatchObject({ status: 'inactive', url: null });
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('after a replacement only the new child gives the address', () => {
    startTunnel('quick', 3999);
    say(0, 'https://old-words-here.trycloudflare.com');
    expect(getTunnelStatus()).toMatchObject({ status: 'starting', url: null });
    say(children.length - 1, 'https://new-words-here.trycloudflare.com');
    expect(getTunnelStatus()).toMatchObject({ status: 'active', url: 'https://new-words-here.trycloudflare.com' });
    stopTunnel();
  });
});
