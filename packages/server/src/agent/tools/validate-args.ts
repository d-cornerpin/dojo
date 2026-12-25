// THE ONE SCHEMA-VALIDATION BOUNDARY: required + type + non-empty come from each tool's own
// input_schema, never a hand-maintained copy: a second copy drifts and kills live tools. Nothing
// goes INSIDE input_schema (it ships to the provider), so the exceptions are `fields` siblings.
import type { ToolDefinition } from './types.js';

/** SCOPE IS THIS LIST, never logic: names, types and emptiness come from each tool's schema; the test pins
 * each name to a real definition. Work verbs validate per operation elsewhere; a new entry is a refusal. */
export const PER_TOOL_VALIDATED_AT_BOUNDARY: readonly string[] = [
  'file_read', 'file_write', 'file_append', 'scratchpad_set',
  'file_patch', 'file_list', 'history_get', 'history_expand',
  'web_search', 'web_fetch', 'open_browser', 'kill_agent',
  'spawn_timeout_decision', 'send_to_agent', 'broadcast_to_group', 'complete_task',
  'work_note', 'healer_log_action', 'healer_propose', 'convert_time',
  'set_user_presence', 'update_agent', 'get_agent_profile', 'create_agent_group',
  'update_group', 'assign_to_group', 'get_group_detail', 'delete_group',
  'mouse_click', 'mouse_move', 'applescript_run', 'web_browse',
  'imessage_send', 'sms_send', 'voice_call', 'voice_call_end',
  'save_technique', 'use_technique', 'technique_read', 'publish_technique',
  'update_technique', 'submit_technique_for_review', 'delete_technique', 'technique_set_placeholder',
  'technique_finalize', 'technique_list_versions', 'vault_remember', 'vault_search',
  'vault_get', 'vault_forget', 'vault_update', 'contact_search',
  'contact_get', 'contact_update', 'contact_forget', 'set_capability_model',
  'set_channel', 'set_daily_limit',
] as const;

/** Null = the call may proceed; else ONE message, byte-identical to what the floor model keys its
 * retries on. Required + type + non-empty only; enums and nested shapes stay with the handler. */
export function validateToolArgs(
  def: ToolDefinition | undefined,
  args: Record<string, unknown>,
): string | null {
  const schema = def?.input_schema;
  if (!schema || !Array.isArray(schema.required) || schema.required.length === 0) return null;

  for (const field of schema.required) {
    const decl = def?.fields?.[field];
    // Guidance-only required field; enforcing it here would be a new refusal. Reason at the declaration.
    if (decl?.requiredNotEnforced !== undefined) continue;

    const value = args[field];
    if (value === undefined || value === null) {
      return `Error: \`${field}\` is required.`;
    }

    const expectedType = (schema.properties as Record<string, { type?: string } | undefined>)[field]?.type;
    if (!expectedType) continue;

    const actualType: string = Array.isArray(value) ? 'array' : typeof value;
    if (actualType !== expectedType) {
      return `Error: \`${field}\` must be a ${expectedType} (got ${actualType}).`;
    }

    if (decl?.allowEmpty) continue;
    if (expectedType === 'string' && !(value as string).trim()) {
      return `Error: \`${field}\` cannot be empty.`;
    }
    if (expectedType === 'array' && (value as unknown[]).length === 0) {
      return `Error: \`${field}\` cannot be empty (pass at least one item).`;
    }
  }
  return null;
}

/** A yes or a no as a model writes one (`true`, "yes", "off", 0), or undefined when it is neither. */
export function yesOrNo(value: unknown): boolean | undefined {
  const word = String(value).trim();
  return /^(true|yes|on|1)$/i.test(word) ? true : /^(false|no|off|0)$/i.test(word) ? false : undefined;
}

type ArgSchema = { type?: unknown; properties?: Record<string, ArgSchema>; items?: ArgSchema };

/** Declared lists whose tool reads a text itself (a command line, "mon,wed"): one is never made a list of one. */
const TEXT_READ_BY_ITS_TOOL = new Set(['argv', 'repeat_days_of_week']);

/** A list of texts sent as one text: the list it spells, else that one value. "*" (every one) stays text for any field. */
function listOfTexts(text: string, field: string): string[] | string {
  if (text.trim() === '*') return '*';
  try {
    const spelled: unknown = JSON.parse(text);
    if (Array.isArray(spelled) && spelled.every((v) => typeof v === 'string')) return spelled;
  } catch { /* not a spelled list */ }
  return TEXT_READ_BY_ITS_TOOL.has(field) ? text : [text];
}

/** A declared object or list sent as text: what it spells, else the text as it came. */
function spelledOut(text: string, type: 'object' | 'array'): unknown {
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === 'object' && Array.isArray(value) === (type === 'array')) return value;
  } catch { /* not spelled JSON */ }
  return text;
}

/** What the model meant, before any check reads the arguments: a declared number, yes/no, list or object sent as text
 *  becomes that, and `dryRun` takes the declared name `dry_run`, in declared lists and objects too. A declared
 *  yes/no that is neither is named in `unread`; everything else is left as it came. */
export function repairArgTypes(def: ToolDefinition | undefined, args: Record<string, unknown>, unread: string[] = []): Record<string, unknown> {
  return repaired(def?.input_schema as ArgSchema | undefined, args, '', unread) as Record<string, unknown>;
}

function repaired(schema: ArgSchema | undefined, value: unknown, at: string, unread: string[]): unknown {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return value;
  if (schema?.type === 'boolean') {
    const meant = yesOrNo(value);
    if (meant === undefined) unread.push(at);
    return meant ?? value;
  }
  if (schema?.type === 'number' && typeof value === 'string' && Number.isFinite(Number(value))) return Number(value);
  if (schema?.type === 'array' && schema.items?.type === 'string' && typeof value === 'string') {
    return listOfTexts(value, at.slice(at.lastIndexOf('.') + 1));
  }
  if ((schema?.type === 'object' || schema?.type === 'array') && typeof value === 'string') {
    const meant = spelledOut(value, schema.type);
    return meant === value ? value : repaired(schema, meant, at, unread);
  }
  if (Array.isArray(value)) return schema?.items ? value.map((v, i) => repaired(schema.items, v, `${at}[${i}]`, unread)) : value;
  const props = schema?.properties;
  if (!props || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([given, v]) => {
    const snake = given.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const key = !Object.hasOwn(props, given) && Object.hasOwn(props, snake) && !Object.hasOwn(value, snake) ? snake : given;
    return [key, repaired(Object.hasOwn(props, key) ? props[key] : undefined, v, at ? `${at}.${key}` : key, unread)];
  }));
}
