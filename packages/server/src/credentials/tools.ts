// The five credential tools agents call from techniques to manage third-party API credentials.

import type { ToolDefinition } from '../agent/tools/types.js';
import { credentialName } from './secret-values.js';
import { unchangedReceipt } from './write-doors.js';
import {
  listCredentials,
  getCredentialByService,
  addCredential,
  updateCredential,
  deleteCredentialByService,
} from './store.js';

export const credentialsToolDefinitions: ToolDefinition[] = [
  {
    name: 'credential_list',
    description: '**This is the canonical place credentials live in the dojo.** API keys, OAuth tokens, PATs, passwords, secrets, and any other authentication material belong here, NEVER in vault_remember (the engine will refuse credential-shaped vault entries). Lists the names + descriptions of all stored credentials. **Never returns the actual credential values** - use credential_get for the names that fill them into a call. Useful at the start of a technique that needs a credential, so you know what is already saved and what you may need to ask the user for.',
    effects: [{ kind: 'secrets', from: 'derived:the encrypted credential store' }],
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'credential_get',
    description: 'Look up a saved credential by service name. Returns a name for each field, {{cred:<service>.<field>}}, never the value: put the name where the value goes in a shell, exec, applescript_run, web_fetch or typing call and the Dojo fills it in as it runs. A web address takes a name only when it is on the login\'s saved `site`. Every read is audit-logged.',
    effects: [{ kind: 'secrets', from: 'derived:the encrypted credential store' }],
    // `site` is a field of the saved login's payload, named to say where a name fills.
    advertisedNotDeclared: {
      site: "a field inside the saved login's `credentials` payload, not a parameter of this tool",
    },
    input_schema: {
      type: 'object',
      properties: {
        service_name: { type: 'string', description: 'Service name the credential is stored under (e.g. "openweather", "github_pat", "shopify"). Case-sensitive. Use credential_list to discover what is stored.' },
      },
      required: ['service_name'],
    },
  },
  {
    name: 'credential_add',
    description: '**This is the ONLY place credentials should be stored in the dojo. Never put API keys, tokens, passwords, or secrets in vault_remember: the engine will refuse those entries.** When the user hands you any value labeled secret/key/token/password/credential (whether for a technique you are building, a placeholder you are filling, or a service the user wants connected), store it here. Pass `credentials` as an OBJECT with whatever fields the service needs (e.g. {api_key: "..."} for a single-key API, or {api_key: "...", workspace_id: "...", secret: "..."} for a multi-field API). Description should be short but specific - what is the credential for, when did the user provide it, what service does it authenticate against. If a credential is already stored under that service_name this REFUSES and tells you when that one was created and by whom: the stored value cannot be recovered once replaced, so either pick an unused service_name, or pass overwrite=true if the user has genuinely handed you a replacement for that same credential. When in doubt, ask the user first.',
    effects: [{ kind: 'secrets', from: 'derived:the encrypted credential store' }],
    fields: {
      'credentials': { secret: true },
    },
    // `site` is a field the caller builds inside the payload, not a parameter of this tool.
    advertisedNotDeclared: {
      site: "a field the caller puts inside the `credentials` payload, not a parameter of this tool",
    },
    input_schema: {
      type: 'object',
      properties: {
        service_name: { type: 'string', description: 'Short identifier (lowercase, no spaces; e.g. "openweather", "github_pat", "shopify_admin"). Used as the key for credential_get / credential_update / credential_delete later.' },
        credentials: { type: 'object', description: 'The credential payload as an object. Single-key APIs: {api_key: "..."}. Multi-key: include each field the API requires. For a login used in a web address, add the field `site` with the site\'s host (e.g. "example.com"): the Dojo fills the login only into addresses on that site.' },
        description: { type: 'string', description: 'Short note about what the credential is for and where the user got it (e.g., "OpenWeatherMap free-tier API key, provided by user on 2026-05-25 for the weather-dashboard technique").' },
        overwrite: { type: 'boolean', description: 'Authorize DESTROYING the value already stored under this service_name. Omit it (or pass false) unless the user has explicitly handed you a replacement for that exact credential: the previous value is unrecoverable and the overwrite is recorded against you.' },
      },
      required: ['service_name', 'credentials'],
    },
  },
  {
    name: 'credential_update',
    description: 'Replace the value of an existing credential, or move a saved login to another site. Pass the same service_name and the new credentials object; to move only the site, pass `site` alone with no `credentials` and every stored field is kept. Optionally pass a new description; omit to leave the existing description unchanged. Use when the user rotates a token or replaces an API key. REQUIRES overwrite=true: replacing a value destroys the stored value permanently (there is no prior version and no undo), and the engine refuses until you say you mean it, with a refusal that tells you when the existing value was created and by whom. Never pass overwrite=true to make an error go away: if you are storing a different service\'s key, use credential_add with a service_name that is not taken.',
    effects: [{ kind: 'secrets', from: 'derived:the encrypted credential store' }],
    fields: {
      'credentials': { secret: true },
    },
    input_schema: {
      type: 'object',
      properties: {
        service_name: { type: 'string', description: 'Service name of the credential to update.' },
        credentials: { type: 'object', description: 'New credential payload (replaces the existing one entirely). Leave it out and pass `site` on its own when the login only needs its site.' },
        site: { type: 'string', description: 'The site this login is saved for: on its own it sets only the login\'s `site` and keeps every stored field, so the value never passes through you; with `credentials` it is saved as their `site`.' },
        description: { type: 'string', description: 'Optional new description.' },
        overwrite: { type: 'boolean', description: 'Required, and must be true: it is needed to replace the stored value or to move a site already saved. The value is lost only when you pass `credentials`; a `site`-only call keeps every stored field.' },
      },
      required: ['service_name'],
    },
  },
  {
    name: 'credential_delete',
    description: 'Permanently delete a credential by service name. Use only when the user explicitly asks to remove it (e.g., they revoked the token, or the technique is no longer needed). Deletion is irreversible - no recycle bin, no prior version. REQUIRES confirm=true: the engine refuses until you say you mean it, and the refusal tells you when the credential was created and by whom. If you only want to REPLACE a value, do not delete - use credential_update with overwrite=true, which keeps the row\'s record of who created it and when.',
    effects: [{ kind: 'secrets', from: 'derived:the encrypted credential store' }],
    input_schema: {
      type: 'object',
      properties: {
        service_name: { type: 'string', description: 'Service name of the credential to delete.' },
        confirm: { type: 'boolean', description: 'Required, and must be true: you are permanently removing this credential and its value cannot be recovered.' },
      },
      required: ['service_name'],
    },
  },
];

// ── Executor ──

/** The login as given, or undefined when no field but a site has a value: saving that would erase the stored fields. */
const loginGiven = (v: unknown): Record<string, unknown> | undefined =>
  (v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).some(([k, x]) => k !== 'site' && String(x ?? '').trim() !== '') ? v as Record<string, unknown> : undefined);

export async function executeCredentialTool(
  name: string,
  args: Record<string, unknown>,
  agentId: string,
): Promise<string> {
  switch (name) {
    case 'credential_list': {
      const records = listCredentials();
      if (records.length === 0) {
        return 'No credentials stored. When the person you are talking to provides one, save it with credential_add(service_name="short-name", credentials={"api_key": "..."}).';
      }
      const lines = records.map(r => {
        const desc = r.description ? ` - ${r.description}` : '';
        const accessed = r.lastAccessedAt ? ` | last accessed ${r.lastAccessedAt}` : '';
        return `- ${r.serviceName}${desc}${accessed}`;
      });
      return `${records.length} credential(s) stored:\n${lines.join('\n')}\n\nUse credential_get(service_name) for the names that fill a value into a call.`;
    }

    case 'credential_get': {
      const serviceName = args.service_name as string;
      if (!serviceName || typeof serviceName !== 'string') {
        return 'Error: service_name is required.';
      }
      let record;
      try {
        record = getCredentialByService(serviceName, agentId);
      } catch (err) {
        return `Error: ${err instanceof Error ? err.message : String(err)}`;
      }
      if (!record) {
        return (
          `No credential found for service "${serviceName}". The name is case-sensitive. ` +
          `Call credential_list() to see the names that ARE stored. If this value has not been ` +
          `saved yet, ask the person you are talking to for it and store it with ` +
          `credential_add(service_name="${serviceName}", credentials={…}). Do not retry this read ` +
          `with the same name: it will fail the same way until something is stored under it.`
        );
      }
      const names = Object.keys(record.credentials).map((field) => `  ${field}: ${credentialName(serviceName, field)}`).join('\n');
      return (
        `Credential "${serviceName}":\n${names}\n\n` +
        'Write a name where its value goes in a shell, exec, applescript_run, web_fetch or typing call: the Dojo puts the value in as the call runs and blanks it in the result. The value itself is never shown. A web address takes a name only when it is on the login\'s saved `site`.'
      );
    }

    case 'credential_add': {
      const serviceName = args.service_name as string;
      const credentials = loginGiven(args.credentials);
      const description = (args.description as string | undefined) ?? null;
      if (!serviceName || typeof serviceName !== 'string') return 'Error: service_name is required.';
      if (!credentials) {
        return 'Error: credentials must be an object with the login\'s fields (e.g. {"api_key": "..."} or {"api_key": "...", "secret": "..."}). Pass a string value as {"value": "..."} if the service needs just one opaque token.';
      }
      // The flag is true only when the model passed it; the store owns the rule.
      const result = addCredential(serviceName, credentials, description, agentId, { overwrite: args.overwrite === true });
      if (!result.ok) return `Error: ${result.error}`;
      if (result.unchanged) return unchangedReceipt(result.record.serviceName, result.descriptionChanged === true);
      return `Credential "${result.record.serviceName}" stored (id: ${result.record.id.slice(0, 8)}). Get its names with credential_get(service_name="${result.record.serviceName}") when you need it for an API call.`;
    }

    case 'credential_update': {
      const serviceName = args.service_name as string;
      const description = (args.description as string | undefined);
      if (!serviceName || typeof serviceName !== 'string') return 'Error: service_name is required.';
      let payload = loginGiven(args.credentials);
      const siteGiven = args.site || (payload ? undefined : (args.credentials as { site?: unknown } | null | undefined)?.site);
      const site = typeof siteGiven === 'string' ? siteGiven.trim() : '';
      // A site on its own repairs a login saved before the site rule: the stored payload is read here and
      // only its site changes, so the value never passes through the agent and the store owns the refusal.
      let overwrite = args.overwrite === true;
      let siteOnly = false;
      if (payload && site !== '') payload = { ...payload, site };
      else if (site !== '') {
        let saved: Record<string, unknown> | undefined;
        try {
          saved = getCredentialByService(serviceName, agentId)?.credentials;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
        payload = { ...saved, site };
        siteOnly = true;
        // A login's first site, or its own site again, destroys nothing; moving it to another site replaces one.
        overwrite ||= typeof saved?.site !== 'string' || saved.site === site;
      }
      if (!payload) {
        return 'Error: pass either a credentials object (e.g. {"api_key": "..."} or {"api_key": "...", "secret": "..."}) or the `site` this login is saved for. Pass a string value as {"value": "..."} if the service needs just one opaque token.';
      }
      const result = updateCredential(serviceName, payload, description, agentId, { overwrite, siteOnly });
      if (!result.ok) return `Error: ${result.error}`;
      if (result.unchanged) return unchangedReceipt(result.record.serviceName, result.descriptionChanged === true);
      // A site-only call kept every stored field, so it says so instead of claiming a value was destroyed.
      if (siteOnly) return `Credential "${result.record.serviceName}" is now saved for the site "${site}"; every stored field is kept.`;
      return `Credential "${result.record.serviceName}" updated: the previous value is gone. Its names from credential_get(service_name="${result.record.serviceName}") now fill in the new value.`;
    }

    case 'credential_delete': {
      const serviceName = args.service_name as string;
      if (!serviceName || typeof serviceName !== 'string') return 'Error: service_name is required.';
      const result = deleteCredentialByService(serviceName, agentId, { confirm: args.confirm === true });
      if (!result.ok) return `Error: ${result.error}`;
      return `Credential "${serviceName}" deleted.`;
    }

    default:
      return `Unknown credential tool: ${name}`;
  }
}
