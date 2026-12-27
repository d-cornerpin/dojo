import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext } from 'playwright';
import { sealSecretToText, openSecretFromText } from '../../credentials/at-rest.js';
import { homeDir } from '../../home.js';

type Account = { id: string; label: string; };
type Selection = { selected: string | null; accounts: Account[]; };
function root(agentId: string) {
  const leaf = createHash('sha256').update(agentId).digest('hex');
  return path.join(homeDir(), '.dojo', 'browser-profiles', leaf);
}
function checkFolder(dir: string) {
  if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory()) throw new Error('Invalid profile folder.');
}
export function accounts(agentId: string): Selection {
  const dir = root(agentId);
  checkFolder(path.dirname(dir));
  checkFolder(dir);
  const file = path.join(dir, 'selection.json');
  if (!fs.existsSync(file)) return { selected: null, accounts: [] };
  const settings: Selection = JSON.parse(fs.readFileSync(file, 'utf8').trim() || '{"selected":null,"accounts":[]}');
  if (
    !settings.accounts.every((a) => /^[0-9a-f-]{36}$/.test(a.id) && typeof a.label === 'string') ||
    (settings.selected !== null && !settings.accounts.some((a) => a.id === settings.selected))
  )
    throw new Error('Invalid browser settings.');
  return settings;
}
function save(dir: string, settings: Selection) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, randomUUID() + '.json');
  fs.writeFileSync(tmp, JSON.stringify(settings), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, 'selection.json'));
}
// Only called by the authenticated dashboard with no session or under the owner's exclusive session lock.
export function configureAccount(agentId: string, op: 'create' | 'select' | 'forget', value: string) {
  const settings = accounts(agentId);
  const dir = root(agentId);
  if (op === 'create') {
    const label = value.trim();
    if (
      !label ||
      label.length > 48 ||
      settings.accounts.length >= 8 ||
      settings.accounts.some((a) => a.label === label)
    )
      throw new Error('Choose a unique account name.');
    const id = randomUUID();
    settings.accounts.push({ label, id });
    settings.selected = id;
  } else if (!value && op === 'select') settings.selected = null;
  else {
    if (!settings.accounts.some((a) => a.id === value)) throw new Error('Unknown account.');
    if (op === 'forget') {
      const target = path.join(dir, value + '.sealed');
      if (fs.existsSync(target)) fs.unlinkSync(target);
      settings.accounts = settings.accounts.filter((a) => a.id !== value);
      if (settings.selected === value) settings.selected = null;
    } else settings.selected = value;
  }
  save(dir, settings);
  return settings;
}
export type State = Awaited<ReturnType<BrowserContext['storageState']>>;
export function loadState(agentId: string, id: string): State | undefined {
  const file = path.join(root(agentId), id + '.sealed');
  if (!fs.existsSync(file)) return;
  return JSON.parse(openSecretFromText(fs.readFileSync(file, 'utf8')));
}
export function saveState(agentId: string, id: string, state: State) {
  if (accounts(agentId).selected !== id) throw Error('Account changed');
  const dir = root(agentId), tmp = path.join(dir, randomUUID() + '.pending');
  fs.writeFileSync(tmp, sealSecretToText(JSON.stringify(state)), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, id + '.sealed'));
}
