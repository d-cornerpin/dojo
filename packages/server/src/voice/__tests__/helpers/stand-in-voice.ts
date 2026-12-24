// A small stand-in for the program that speaks (dojo-voice) and one for macOS's `say`, both real processes. A file
// that drives the local voice mocks, with paths relative to itself (these are for a file in `voice/__tests__`):
//
//   vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
//   vi.mock('node:child_process', async (orig) => (await import('./helpers/stand-in-voice.js')).childProcessMock(await orig()));
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { VOICES } from '../../voices.js';

const dir = path.join(process.env.DOJO_HOME!, 'stand-in-voice');
export const phononDir = path.join(process.env.DOJO_HOME!, '.dojo', 'voice', 'phonon');
const asked = path.join(dir, 'asked.jsonl');
const said = path.join(dir, 'said.jsonl');

const node = `#!${process.execPath}\nconst fs = require('fs');\n`;
// Each character of a text is one sample, a hundred times its code, in two pieces.
const PROGRAM = `${node}
const send = (m) => fs.writeSync(1, JSON.stringify(m) + '\\n');
if (fs.existsSync(${JSON.stringify(path.join(dir, 'broken'))})) { console.error('Error: no such instruction'); process.exit(1); }
send({ ready: 24000 });
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, text, voice, pace } = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(asked)}, JSON.stringify({ text, voice, pace }) + '\\n');
  if (text.includes('slowly')) { const until = Date.now() + 400; while (Date.now() < until); }
  if (text.includes('die now')) process.kill(process.pid, 'SIGKILL');
  if (text.includes('go quiet')) return send({ id, pcm: 'AAAA' });
  if (text.includes('piece by piece')) {
    let n = 0;
    const t = setInterval(() => { send({ id, pcm: 'ZAA=' }); if (++n === 4) { clearInterval(t); send({ id, done: true }); } }, 900);
    return;
  }
  const file = ${JSON.stringify(phononDir)} + '/voices/' + voice + '.safetensors';
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === 'damaged') return send({ id, error: 'path: "' + file + '" header too large' });
  if (text.includes('refused')) return send({ id, error: 'cannot say that' });
  // "trailing off" ends in a second of quiet, as every piece of the real program does.
  const pcm = Buffer.alloc((text.length + (text.includes('trailing off') ? 24000 : 0)) * 2);
  [...text].forEach((c, i) => pcm.writeInt16LE(c.charCodeAt(0) * 100, i * 2));
  send({ id, pcm: pcm.subarray(0, 4).toString('base64') });
  send({ id, pcm: pcm.subarray(4).toString('base64') });
  send({ id, done: true });
}).on('close', () => process.exit(0));
`;
// The Mac's voice: always the same three samples.
const SAY = `${node}
fs.appendFileSync(${JSON.stringify(said)}, JSON.stringify(fs.readFileSync(0, 'utf8')) + '\\n');
const wav = Buffer.alloc(50);
wav.write('RIFF', 0); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(6, 40);
fs.writeFileSync(process.argv[process.argv.indexOf('-o') + 1], wav);
`;

export const modelManagerMock = <T extends object>(real: T): T => ({ ...real, PHONON_PROGRAM: path.join(dir, 'dojo-voice'), PHONON_QUIET_MS: 2500 });
export const childProcessMock = (real: typeof import('node:child_process')) => {
  const execFile = (cmd: string, args: string[], done: (err: Error | null, out: string) => void) => real.execFile(cmd === '/usr/bin/say' ? path.join(dir, 'say') : cmd, args, done);
  // Promisified, the real one also hands out its child.
  const promised = (cmd: string, args: string[]) => {
    let child: unknown;
    const ended = new Promise((res, rej) => { child = execFile(cmd, args, (err, stdout) => (err ? rej(err) : res({ stdout }))); });
    return Object.assign(ended, { child });
  };
  return { ...real, execFile: Object.assign(execFile, { [promisify.custom]: promised }) };
};

/** Fresh programs; Phonon's files on disk unless `onDisk` is false. */
export function setUpVoice(onDisk = true): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(phononDir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'dojo-voice'), PROGRAM, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'say'), SAY, { mode: 0o755 });
  if (onDisk) putPhononOnDisk();
}
export function putPhononOnDisk(): void {
  fs.mkdirSync(path.join(phononDir, 'voices'), { recursive: true });
  for (const f of ['config.json', 'tokenizer.json', 'model.q8.gguf', ...VOICES.map((v) => `voices/${v.id}.safetensors`)]) fs.writeFileSync(path.join(phononDir, f), 'x');
}
export const damageVoice = (id: string): void => fs.writeFileSync(path.join(phononDir, 'voices', `${id}.safetensors`), 'damaged');
/** Whether the program can start at all. */
export const breakVoice = (broken: boolean): void => {
  if (broken) fs.writeFileSync(path.join(dir, 'broken'), ''); else fs.rmSync(path.join(dir, 'broken'), { force: true });
};

const lines = <T>(file: string): T[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as T) : []);
/** What Phonon was asked, and what the Mac's own voice said. */
export const askedOfPhonon = (): Array<{ text: string; voice: string; pace: number }> => lines(asked);
export const saidByMac = (): string[] => lines(said);

/** The samples Phonon answers for a text. */
export const samplesOf = (text: string): number[] => [...text].map((c) => (c.charCodeAt(0) * 100) / 0x7FFF);

/** A database of its own (`dbMock`), its saved settings, and what the owner was told on standing cards. */
const store: { db: Database.Database | null } = { db: null };
export const dbMock = () => ({ getDb: () => store.db!, closeDb: () => {}, getDbPath: () => ':memory:' });
export function freshDb(runMigrations: () => void): void { store.db?.close(); store.db = new Database(':memory:'); runMigrations(); }
export const save = (key: string, value: string): void => { store.db!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value); };
export const savedVoice = (): string | undefined => (store.db!.prepare("SELECT value FROM config WHERE key = 'voice.preferred_voice'").get() as { value: string } | undefined)?.value;
export const toldOwner = (key: string): string[] => (store.db!.prepare("SELECT value FROM healer_state WHERE scope = 'owner_told' AND key = ?").all(key) as Array<{ value: string }>).map((r) => r.value);
