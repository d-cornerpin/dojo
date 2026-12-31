// Redacts the tool arguments a definition declares secret (`fields: { <arg>: { secret: true } }`), never by
// value shape; an undeclared field is not redacted. The declaration sits beside input_schema, not in it,
// because input_schema goes to the provider verbatim. Only stored copies change; the executor gets real values.

import { getDb } from '../db/connection.js';
import { currentToolName } from '../tools/aliases.js';
import { declaredSecretFieldsByTool, getToolRegistry } from '../agent/tools/registry.js';
import { openPageAddress } from '../agent/browser.js';
import { getCredentialByService, openedCredentials } from './store.js';
// secret-values.ts is a leaf so credentials/tools.ts reaches it without a cycle through the tool registry.
import {
  REDACTED_CREDENTIAL,
  CREDENTIAL_NAME,
  canBeNamed,
  credentialName,
  noteHandedCredentialValues,
  noteFilledValues,
  noteSavedLogin,
  hasHandedCredentialValues,
  redactHandedCredentials,
} from './secret-values.js';
export {
  REDACTED_CREDENTIAL,
  noteHandedCredentialValues,
  hasHandedCredentialValues,
  redactHandedCredentials,
  forgetHandedCredentialValues,
} from './secret-values.js';


// Declared secret fields by tool, memoised because every persisted tool call reads it. Deliberately undeclared:
// credential_get/delete service_name (not secret), approve_destructive_action.token (the engine prints it
// itself), vault_remember.content (the vault refuses credential-shaped content).
let secretFieldMemo: ReadonlyMap<string, readonly string[]> | null = null;

export function getSecretToolFields(): ReadonlyMap<string, readonly string[]> {
  if (!secretFieldMemo) secretFieldMemo = declaredSecretFieldsByTool();
  return secretFieldMemo;
}

/** Declared secret fields by canonical name; an alias counts as the tool it stands for. */
export function secretFieldsFor(toolName: string): readonly string[] | undefined {
  return getSecretToolFields().get(toolName) ?? getSecretToolFields().get(currentToolName(toolName));
}

/** Every leaf of a declared secret field becomes the sentinel; structure stays. */
function redactLeaves(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(redactLeaves);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactLeaves(v);
    return out;
  }
  // Every leaf type, since a PIN is a secret too; keys survive so replayed history shows which fields were sent.
  return REDACTED_CREDENTIAL;
}

/** A login's `site` is a public address; every other field, a user name too, is kept out of what the engine writes. */
const isPublicField = (field: string): boolean => field === 'site';

/** Every string leaf of a declared secret field, for the value-scrub set. */
function collectLeafStrings(value: unknown, into: string[]): void {
  if (typeof value === 'string') { into.push(value); return; }
  if (Array.isArray(value)) { for (const v of value) collectLeafStrings(v, into); return; }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (!isPublicField(k)) collectLeafStrings(v, into);
  }
}

/** Persisted args: the same reference when nothing is declared, and the input is never mutated. */
export function redactDeclaredSecretArgs(
  toolName: string,
  args: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!args) return args;
  const fields = secretFieldsFor(toolName);
  if (!fields) return args;
  let out: Record<string, unknown> | null = null;
  for (const field of fields) {
    if (!(field in args)) continue;
    if (!out) out = { ...args };
    out[field] = redactLeaves(args[field]);
  }
  // Unparsed arguments keep their raw text under this key; for a tool that declares a secret it may hold one.
  if (typeof args.__malformed_args === 'string') out = { ...(out ?? args), __malformed_args: REDACTED_CREDENTIAL };
  return out ?? args;
}

const lengthOf = (v: unknown): unknown => (v == null ? v : `<text, ${(typeof v === 'string' ? v : JSON.stringify(v)).length} characters>`);
type Shape = Record<string, { items?: { properties?: Shape } } | undefined>;

/** The arguments as a log line or a notice shows them: a declared secret blanked, and for a tool that types into fields
 *  each typed text, and any argument the tool does not declare, as its length. */
export function argsForPeople(toolName: string, args: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const shown = redactDeclaredSecretArgs(toolName, args);
  const def = getToolRegistry().get(currentToolName(toolName))?.def;
  const typed = Object.entries(def?.fields ?? {}).flatMap(([path, decl]) => (decl.typed ? [path] : []));
  if (!shown || !def || typed.length === 0) return shown;
  const lengths = (props: Shape, given: object, at: string): Record<string, unknown> => Object.fromEntries(Object.entries(given).map(([k, v]) => {
    const inner = props[k]?.items?.properties;
    if (inner && Array.isArray(v)) return [k, v.map((x) => (x && typeof x === 'object' ? lengths(inner, x, `${k}[].`) : lengthOf(x)))];
    return [k, inner || !props[k] || typed.includes(at + k) ? lengthOf(v) : v];
  }));
  return lengths(def.input_schema.properties as Shape, shown, '');
}

// The arguments a saved login is filled into: what a command, a web call or typing runs with. Never a stored or sent field.
const FILLED: Readonly<Record<string, readonly string[]>> = {
  exec: ['argv'], shell: ['script'], applescript_run: ['script'],
  web_fetch: ['url'], web_browse: ['url', 'text', 'fields'], mac_control: ['text', 'fields'],
};

// How a name reads to a child process that takes its value from its own environment instead of the text it runs:
// `quotes` open a string in that language, `comment` begins a comment when it starts a word, `kept` is the quote
// whose pair round a name alone stays, `nests` says a `$( )` or a pair of backticks starts its own quoting and `$'`
// opens a string a backslash escapes in, `heredoc` matches a here-document operator (its dash, quoting and closing
// word), and `spell` writes the reference inside the one left `open` ('' for none).
type Reference = { quotes: string; comment?: string; kept?: string; nests?: true; heredoc?: RegExp; spell: (n: number, open: string) => string };
const REFERENCE: Readonly<Record<string, Reference | undefined>> = {
  shell: { quotes: `'"`, comment: '#', kept: '"', nests: true, heredoc: /^<<(-?)[ \t]*(\\?)(['"]?)([A-Za-z_]\w*)\3/, spell: (n, open) => (open.endsWith("'") ? `'"\${DOJO_CRED_${n}}"${open}` : `\${DOJO_CRED_${n}}`) },
  applescript_run: { quotes: '"', spell: (n, open) => (open ? `" & ` : '') + `(do shell script "printf %s \\"$DOJO_CRED_${n}\\"" without altering line endings)` + (open ? ` & "` : '') },
};
// A name with one pair of matching quotes directly round it, which the run form drops unless it is the `kept` quote.
const QUOTED_NAME = new RegExp(`(['"]?)(${CREDENTIAL_NAME.source})\\1`, 'g');

/** True while an arithmetic `((` is still open before `i` on its line, so a `<<` there is a shift, not a here-document. */
const arithmeticOpen = (text: string, i: number): boolean => {
  const line = text.slice(text.lastIndexOf('\n', i - 1) + 1, i);
  return (line.match(/\(\(/g) || []).length > (line.match(/\)\)/g) || []).length;
};

/** The quote of `ref.quotes` still open at the end of `text`, '' when none is; a backslash outside single quotes
 *  escapes, and outside quotes a comment that starts a word is skipped to the end of its line and a here-document's
 *  body, plain text in which no quote opens, is skipped to its closing line; `text` ending inside a body gives '<<',
 *  or "<<'" when its closing word was quoted, so nothing in it expands. A command substitution keeps the quote round
 *  it on `outer` and starts with none, inside a double quote and a here-document's body too. */
function openQuote(text: string, ref: Reference): string {
  let open = '', body: RegExp | undefined, inBody = '', doc: RegExpExecArray | null | undefined;
  const outer: Array<{ open: string; end: string; parens: number }> = [];
  for (let i = 0; i < text.length; i++) {
    const within = outer.at(-1);
    if (text[i] === '\\' && open !== "'") i++;
    else if (!open.startsWith('<<') && text[i] === open.at(-1)) open = '';
    else if (!open && within && within.parens === 0 && text[i] === within.end) open = outer.pop()!.open;
    else if (ref.nests && !open.endsWith("'") && (text[i] === '`' || text.startsWith('$(', i))) {
      outer.push({ open, end: text[i] === '`' ? '`' : ')', parens: 0 });
      if (text[i] === '$') i++;
      open = '';
    }
    else if (open) continue;
    else if (within?.end === ')' && '()'.includes(text[i])) within.parens += text[i] === '(' ? 1 : -1;
    else if (ref.nests && text.startsWith("$'", i)) { open = "$'"; i++; }
    else if (text[i] === '\n' && body) {
      const end = body.exec(text.slice(i + 1));
      if (!end && inBody === "<<'") return inBody;
      if (end) i += end.index + end[0].length;
      else open = inBody;
      body = undefined;
    }
    else if (text[i] === ref.comment && /^$|[\s;|&(]/.test(text[i - 1] ?? '')) {
      i = text.indexOf('\n', i) - 1;
      if (i < 0) break;
    }
    else if (text[i] === '<' && text[i - 1] !== '<' && !arithmeticOpen(text, i) && (doc = ref.heredoc?.exec(text.slice(i)))) {
      body = new RegExp(`^${doc[1] ? '\\t*' : ''}${doc[4]}$`, 'm');
      inBody = doc[2] || doc[3] ? "<<'" : '<<';
      i += doc[0].length - 1;
    }
    else if (ref.quotes.includes(text[i])) open = text[i];
  }
  return open;
}

/** Why a name went unfilled; `site` (the login's saved site, null when it has none) only for an off-site address. */
type MissingName = { service: string; field: string; site?: string | null; heredoc?: true };

/** The host of an address, lowercased; an address that does not parse has no host. */
function hostOf(address: string): string {
  try { return new URL(address).hostname.toLowerCase(); } catch { return ''; }
}

/** A value as it reads inside an address after `before`: percent-encoded, but in the path its slashes still divide it. */
function inAddress(before: string, value: string): string {
  const path = /^[^:/?#]+:\/\/[^/?#]*\/[^?#]*$/.test(before);
  return path ? value.split('/').map(encodeURIComponent).join('/') : encodeURIComponent(value);
}

/** These arguments with every saved-login name in a FILLED argument replaced by its value, which joins `values`; `run`
 *  and `env` are the same arguments for a child process that reads a name from its own environment instead of the text
 *  (`env` is nothing at all when no name was filled, so the child inherits the server's environment as it did).
 *  Touches no scrub set, and with `count` false counts no use of a login, so a judge (the destructive hold) can look.
 *  `missing` is the first name left unfilled (no login answers it, or an address off the login's own site); then
 *  nothing is filled. */
export function filledCredentialArgs(agentId: string, toolName: string, args: Record<string, unknown>, look: { count?: boolean } = {}):
  { args: Record<string, unknown>; run: Record<string, unknown>; env: Record<string, string> | undefined; missing: MissingName | null; values: string[] } {
  const runArgs = new Set(FILLED[toolName] ?? []);
  const ref = REFERENCE[toolName];
  const given = new Map<string, string>();
  const values: string[] = [];
  let filled = false;
  let missing: MissingName | null = null;
  const fill = (k: string, v: unknown): unknown => {
    if (typeof v === 'string') {
      return v.replace(CREDENTIAL_NAME, (name, service: string, field: string, at: number) => {
        const cred = getCredentialByService(service, agentId, look);
        const value = cred?.credentials[field];
        if (value === undefined) { missing ??= { service, field }; return name; }
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        // An address binds a name to the address it holds (the value's own when the name is all of it), text typed into
        // a browser page to the page that is open: it fills only on the login's own `site`, so no page draws it off elsewhere.
        if (k === 'url' || toolName === 'web_browse') {
          const site = typeof cred?.credentials.site === 'string' ? cred.credentials.site : null;
          const host = hostOf(k !== 'url' ? openPageAddress(agentId) ?? '' : v === name ? text : v);
          const want = site ? hostOf(site) || site.toLowerCase() : '';
          if (!want || (host !== want && !host.endsWith(`.${want}`))) {
            missing ??= { service, field, site };
            return name;
          }
        }
        const put = k === 'url' && v !== name ? inAddress(v.slice(0, at), text) : text;
        filled = true;
        if (!isPublicField(field)) values.push(...new Set([text, put]));
        if (ref) given.set(name, text);
        return put;
      });
    }
    if (Array.isArray(v)) return v.map((x) => fill(k, x));
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([inner, x]) => [inner, fill(k, x)])) : v;
  };
  const out = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, runArgs.has(k) ? fill(k, v) : v]));
  if (missing || !filled) return { args, run: args, env: undefined, missing, values: [] };
  // One number per name, counted from 1 in the order the names first appear; the same name twice takes one number.
  const order = [...given.keys()];
  const env = Object.fromEntries([...given].map(([, text], i) => [`DOJO_CRED_${i + 1}`, text]));
  // Quotes round the name alone are dropped, but for the kept quote; any other quote stays and the name is spelled inside it.
  const run = ref ? Object.fromEntries(Object.entries(args).map(([k, v]) => [k, runArgs.has(k) && typeof v === 'string'
    ? v.replace(QUOTED_NAME, (all, q: string, name: string, service: string, field: string, at: number) => {
      const n = order.indexOf(name) + 1, open = openQuote(v.slice(0, at + q.length), ref);
      if (open === "<<'") { missing ??= { service, field, heredoc: true }; return all; }
      return q && open === q && q !== ref.kept ? ref.spell(n, '') : q + ref.spell(n, open) + q;
    }) : v])) : out;
  if (missing) return { args, run: args, env: undefined, missing, values: [] };
  return { args: out, run, env, missing: null, values };
}

/** The args a call runs with: each saved-login name in a FILLED argument becomes its value, which joins the values
 *  blanked wherever the engine writes text out, and `run` and `env` are what the child process gets when a tool reads
 *  its value from its own environment. `missing` is the first name left unfilled, because no saved login answers it or
 *  because the address, or the page a call types into, is not on the login's own site; then nothing is filled. */
export function fillCredentialNames(agentId: string, toolName: string, args: Record<string, unknown>):
  { args: Record<string, unknown>; run: Record<string, unknown>; env: Record<string, string> | undefined; missing: MissingName | null; release: () => void } {
  const filled = filledCredentialArgs(agentId, toolName, args);
  if (filled.missing) return { args, run: args, env: undefined, missing: filled.missing, release: () => {} };
  noteHandedCredentialValues(agentId, filled.values);
  return { args: filled.args, run: filled.run, env: filled.env, missing: null, release: noteFilledValues(agentId, filled.values) };
}

/** At start, the saved logins' secrets are known again for the record of a send, and their values are blanked for the agents
 *  that handled them: every field for the agent that saved the login, and one field for each agent whose stored calls name it. */
export function recallHandedCredentials(): void {
  const agentsNaming = getDb().prepare(
    `SELECT DISTINCT m.agent_id FROM messages_fts fts CROSS JOIN messages m ON m.rowid = fts.rowid
      WHERE messages_fts MATCH ? AND m.role = 'assistant' AND instr(m.content, ?) > 0`).pluck();
  for (const { serviceName, credentials, createdByAgentId } of openedCredentials()) {
    noteSavedLogin(credentials);
    for (const [field, value] of Object.entries(credentials)) {
      if (isPublicField(field)) continue;
      // The forms a call is filled with: the text, and the text inside an address before and in its path.
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      const values = [text, inAddress('', text), inAddress('https://host/', text)];
      collectLeafStrings(value, values);
      const name = credentialName(serviceName, field);
      const naming = canBeNamed(serviceName, field) ? agentsNaming.all(`"${name}"`, name) as string[] : [];
      for (const agentId of [createdByAgentId, ...naming]) if (agentId) noteHandedCredentialValues(agentId, values);
    }
  }
}

/** Register declared secret values for the value scrub before any persist, index or broadcast; idempotent. */
export function noteDeclaredSecretsFromToolCalls(
  agentId: string,
  toolCalls: ReadonlyArray<{ name: string; arguments?: Record<string, unknown> }>,
): void {
  const found: string[] = [];
  for (const tc of toolCalls) {
    const fields = secretFieldsFor(tc.name);
    if (!fields || !tc.arguments) continue;
    for (const field of fields) collectLeafStrings(tc.arguments[field], found);
  }
  if (found.length > 0) noteHandedCredentialValues(agentId, found);
}

// The persist seam for assistant blocks: declared-field redaction first, then the handled-value scrub.
// Returns the stored copy; the caller keeps its own untouched array for the live model call.
export function redactAssistantBlocksForPersist<T extends { type: string }>(
  agentId: string,
  blocks: readonly T[],
): T[] {
  const scrubValues = hasHandedCredentialValues(agentId);
  const scrubValue = (v: unknown): unknown => {
    if (typeof v === 'string') return redactHandedCredentials(agentId, v);
    if (Array.isArray(v)) return v.map(scrubValue);
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) o[k] = scrubValue(val);
      return o;
    }
    return v;
  };
  return blocks.map((block) => {
    if (block.type === 'tool_use') {
      const b = block as unknown as { name: string; input?: Record<string, unknown> };
      const declared = redactDeclaredSecretArgs(b.name, b.input);
      const input = scrubValues ? scrubValue(declared) : declared;
      return (input === b.input ? block : { ...block, input }) as T;
    }
    if (block.type === 'text' && scrubValues) {
      const b = block as unknown as { text: string };
      return { ...block, text: redactHandedCredentials(agentId, b.text) } as T;
    }
    return block;
  });
}
