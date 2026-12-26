// A OneDrive of one account for the office tools: files by id, each with a name, bytes and a version. A Word save
// lands at once; an Excel Workbook edit is in the file only when `save` says so, unless `savesAtOnce`.
import { vi } from 'vitest';

type File = { name: string; bytes: Buffer; version: number; saving: Buffer[] };

export const drive = {
  files: new Map<string, File>(),
  savesAtOnce: false,
  refusesDownload: false,
  downloads: 0,
  /** How many more downloads, and questions about a file, are answered before they are refused. */
  downloadsLeft: Infinity,
  looksLeft: Infinity,
  held: null as Promise<void> | null,
  events: [] as Array<{ type: string; data: { path?: string; title?: string } }>,
  put(id: string, name: string, text: string | Buffer): void {
    this.files.set(id, { name, bytes: Buffer.from(text), version: 1, saving: [] });
  },
  /** Excel saves the oldest edit still waiting. */
  save(id: string): void {
    const file = this.files.get(id)!;
    Object.assign(file, { bytes: file.saving.shift()!, version: file.version + 1 });
  },
  /** The next download answers, with what was there when it was asked, only once the returned function is called. */
  holdDownload(): () => void {
    let release!: () => void;
    this.held = new Promise<void>((done) => { release = done; });
    return release;
  },
};

const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => '' });

export const mocks = {
  auth: { isMicrosoftConnected: () => true, getValidAccessTokenForAccount: async () => 'token' },
  accounts: { listMicrosoftAccounts: () => [{ id: 'acct', kind: 'agent', email: 'agent@example.com', connected: true }] },
  activity: { logMicrosoftActivity: vi.fn() },
  ws: { broadcast: (event: (typeof drive.events)[number]) => { drive.events.push(event); }, stampPersistedRow: (event: unknown) => event },
  graph: {
    GRAPH_BASE: 'https://graph.test/v1.0',
    graphFetch: async (_agentId: string, url: string, init?: { method?: string; body?: string }) => {
      const id = url.match(/items\/([^/?]+)/)![1];
      const file = drive.files.get(id)!;
      if (init?.method === 'PATCH') {
        file.saving.push(Buffer.from((JSON.parse(init.body!) as { values: string[][] }).values[0][0]));
        if (drive.savesAtOnce) drive.save(id);
        return answer({});
      }
      if (drive.looksLeft-- <= 0) return { ok: false, status: 429, json: async () => ({}), text: async () => '' };
      return answer({ name: file.name, eTag: `e${file.version}`, cTag: `c${file.version}` });
    },
  },
  chunk: {
    downloadDriveFile: async (_agentId: string, _token: string, _prefix: string, id: string) => {
      drive.downloads++;
      if (drive.refusesDownload || drive.downloadsLeft-- <= 0) return { ok: false, status: 503 };
      const { bytes } = drive.files.get(id)!;
      const held = drive.held;
      drive.held = null;
      await held;
      return { ok: true, bytes };
    },
    uploadDriveFile: async (_agentId: string, _token: string, _prefix: string, _folder: unknown, name: string, bytes: Buffer, _type: string, _conflict: string, onto?: { itemId: string }) => {
      const id = onto?.itemId ?? `new-${drive.files.size + 1}`;
      drive.files.set(id, { name, bytes, version: (drive.files.get(id)?.version ?? 0) + 1, saving: [] });
      return { ok: true, item: { id, name, webUrl: `https://drive.test/${id}` } };
    },
  },
};
