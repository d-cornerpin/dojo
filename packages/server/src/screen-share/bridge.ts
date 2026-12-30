// ════════════════════════════════════════
// VNC WebSocket Bridge
// A pipe between a browser noVNC client (binary WebSocket) and the local macOS
// Screen Sharing server (TCP localhost:5900). Authenticated by the dojo session (cookie or Bearer header)
// AND gated on the feature being enabled.
//
// With the Mac's sign-in saved, the bridge signs in as that user itself (Apple's
// way, type 30), which shows their desktop, and the viewer has nothing to type: the
// dojo login is its only door. Else the viewer is offered ONLY the screen-sharing
// password (type 2), which names no user, so macOS may show its login window.
// ════════════════════════════════════════

import crypto from 'node:crypto';
import net from 'node:net';
import jwt from 'jsonwebtoken';
import type { WSContext } from 'hono/ws';
import { getJwtSecret } from '../config/loader.js';
import { createLogger } from '../logger.js';
import { isScreenShareEnabled, macAccount, macSignIn, setMacAccount, type MacAccount } from './manager.js';

const logger = createLogger('screen-share-bridge');
const VNC_PORT = 5900;
const VNC_AUTH_TYPE = 2; // classic VNC password auth
const MAC_USER_AUTH_TYPE = 30; // Apple's: a user name and password
const REFUSED = "The Mac refused the saved sign-in. Enter it again in Settings, Security. Until then, Reconnect uses the screen-sharing password.";

/** The account as macOS wants it: sealed with a key agreed over Diffie-Hellman, then this side's half of that key. */
function sealForMac({ username, password }: MacAccount, generator: Buffer, prime: Buffer, theirs: Buffer): Buffer {
  const dh = crypto.createDiffieHellman(prime, generator);
  const full = (n: Buffer) => Buffer.concat([Buffer.alloc(prime.length - n.length), n]);
  const ours = full(dh.generateKeys());
  const key = crypto.createHash('md5').update(full(dh.computeSecret(theirs))).digest();
  const plain = crypto.randomBytes(128);
  [username, password].forEach((text, i) => Buffer.from(`${text}\0`).copy(plain, i * 64));
  return Buffer.concat([crypto.createCipheriv('aes-128-ecb', key, null).setAutoPadding(false).update(plain), ours]);
}

function userIdOf(token: string | null): string | null { if (!token) return null; try { return (jwt.verify(token, getJwtSecret()) as { userId: string }).userId; } catch { return null; } }

function toBuffer(data: unknown): Buffer | null {
  if (typeof data === 'string') return null; // RFB is binary; ignore stray text
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (data instanceof Uint8Array) return Buffer.from(data);
  return null;
}

// Every open viewer's own way of being cut off: switching the feature off, or a password change, ends it.
const openViewers = new Set<(reason: string) => void>();

export function closeViewers(reason: string): void {
  for (const drop of [...openViewers]) drop(reason);
}

// Per-connection bridge (the factory runs once per WebSocket). Exposes simple
// methods so the Hono handler literal in server.ts stays typed against Hono.
export function createVncBridge(token: string | null) {
  let tcp: net.Socket | null = null;
  let userId = '';
  // What the viewer holds down on the Mac, as the message that lets go of it: a key by its number, the mouse as 'mouse'.
  const held = new Map<number | 'mouse', Buffer>();
  const noteHeld = (m: Buffer) => {
    const key = m.length === 8 && m[0] === 4 ? m.readUInt32BE(4) : m.length === 6 && m[0] === 5 ? 'mouse' : null;
    if (key === null) return;
    if (m[1]) held.set(key, Buffer.from([m[0], 0, ...m.subarray(2)]));
    else held.delete(key);
  };

  // Server->client handshake rewrite: pass the 12-byte ProtocolVersion, then
  // sign in with the saved account ('key', 'answer'), or rewrite the security-types
  // list to offer ONLY type 2. After that, the bridge is a transparent pipe.
  let hsPhase: 'version' | 'sectypes' | 'key' | 'answer' | 'done' = 'version';
  let choiceDue = false;   // the bridge signed in: the viewer's choice of a way in is not the Mac's to hear
  let hsBuf = Buffer.alloc(0);

  const sendBin = (ws: WSContext, data: Buffer) => {
    try { ws.send(new Uint8Array(data)); } catch { /* client gone */ }
  };

  const handleServerData = (ws: WSContext, chunk: Buffer) => {
    if (hsPhase === 'done') { sendBin(ws, chunk); return; }
    hsBuf = Buffer.concat([hsBuf, chunk]);

    if (hsPhase === 'version') {
      if (hsBuf.length < 12) return;
      sendBin(ws, hsBuf.subarray(0, 12));
      hsBuf = hsBuf.subarray(12);
      hsPhase = 'sectypes';
    }

    if (hsPhase === 'sectypes') {
      if (hsBuf.length < 1) return;
      const count = hsBuf[0];
      if (count === 0) {
        // Server-side handshake failure (count 0, then a reason string): pass through.
        sendBin(ws, hsBuf);
        hsBuf = Buffer.alloc(0);
        hsPhase = 'done';
        return;
      }
      if (hsBuf.length < 1 + count) return; // wait for the full list
      const types = hsBuf.subarray(1, 1 + count);
      const rest = hsBuf.subarray(1 + count);
      if (types.includes(MAC_USER_AUTH_TYPE) && macSignIn() === 'saved') {
        tcp?.write(Buffer.from([MAC_USER_AUTH_TYPE]));
        hsPhase = 'key';
        hsBuf = rest;
        return;
      }
      if (types.includes(VNC_AUTH_TYPE)) {
        sendBin(ws, Buffer.from([1, VNC_AUTH_TYPE]));
        logger.info('VNC bridge: offering VNC password auth only (type 2)', { userId, serverOffered: Array.from(types) });
      } else {
        sendBin(ws, hsBuf.subarray(0, 1 + count));
        logger.warn('VNC bridge: VNC password auth not offered by macOS; passing types through', { userId, serverOffered: Array.from(types) });
      }
      hsPhase = 'done';
      hsBuf = Buffer.alloc(0);
      if (rest.length > 0) sendBin(ws, rest);
    }

    if (hsPhase === 'key') {
      const size = hsBuf.length < 4 ? 0 : hsBuf.readUInt16BE(2);
      if (!size || hsBuf.length < 4 + 2 * size) return;
      const account = macAccount();
      if (account) tcp?.write(sealForMac(account, hsBuf.subarray(0, 2), hsBuf.subarray(4, 4 + size), hsBuf.subarray(4 + size, 4 + 2 * size)));
      hsPhase = 'answer';
      hsBuf = Buffer.alloc(0);
    } else if (hsPhase === 'answer' && hsBuf.length >= 4) {
      hsPhase = 'done';
      if (hsBuf.readUInt32BE(0) !== 0) {
        setMacAccount('refused'); // forgotten, so never tried again: repeated wrong tries can lock the Mac's account
        logger.warn('VNC bridge: the Mac refused the saved sign-in', { userId });
        sendBin(ws, Buffer.concat([Buffer.from([0, 0, 0, 0, REFUSED.length]), Buffer.from(REFUSED)]));
        return;
      }
      logger.info('VNC bridge: signed in to the Mac with the saved sign-in', { userId });
      choiceDue = true;
      sendBin(ws, Buffer.from([1, 1, 0, 0, 0, 0])); // one way in, nothing asked for, and it is accepted
    }
  };

  let drop: ((reason: string) => void) | null = null;

  const teardown = () => {
    if (drop) openViewers.delete(drop);
    if (tcp) {
      // After a letting go the Mac hangs up itself: cutting the line could overtake it.
      if (held.size) tcp.end(Buffer.concat([...held.values()]));
      else tcp.destroy();
      tcp = null;
    }
  };

  return {
    open(ws: WSContext): void {
      if (!isScreenShareEnabled()) {
        ws.close(1008, 'Screen sharing is disabled');
        return;
      }
      const uid = userIdOf(token);
      if (!uid) {
        ws.close(1008, 'Authentication required');
        return;
      }
      userId = uid;
      drop = (reason) => {
        teardown();
        try { ws.close(1008, reason); } catch { /* client gone */ }
      };
      openViewers.add(drop);

      tcp = net.connect(VNC_PORT, '127.0.0.1');
      tcp.on('data', (chunk: Buffer) => {
        try { handleServerData(ws, chunk); } catch (err) {
          logger.warn('VNC bridge: the sign-in to the Mac failed', { error: err instanceof Error ? err.message : String(err), userId });
          drop?.('Sign-in to the Mac failed');
        }
      });
      tcp.on('close', () => {
        try { ws.close(1000, 'VNC closed'); } catch { /* ignore */ }
      });
      tcp.on('error', (err) => {
        logger.warn('VNC socket error', { error: err instanceof Error ? err.message : String(err), userId });
        try { ws.close(1011, 'VNC connection failed'); } catch { /* ignore */ }
        teardown();
      });
      logger.info('VNC bridge opened', { userId });
    },

    message(data: unknown): void {
      if (!tcp) return;
      const buf = toBuffer(data);
      if (buf && choiceDue) { choiceDue = false; return; }
      if (buf) { noteHeld(buf); tcp.write(buf); }
    },

    close(): void {
      teardown();
      logger.info('VNC bridge closed', { userId });
    },

    error(err: unknown): void {
      logger.warn('VNC bridge WS error', { error: err instanceof Error ? err.message : String(err), userId });
      teardown();
    },
  };
}
