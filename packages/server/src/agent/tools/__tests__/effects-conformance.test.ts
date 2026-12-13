// Proves every runtime-exposed tool definition declares well formed effects and inherits
// them through the twin spread; advertised parameters resolve; declaration keys stay off the wire.
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { getAllToolDefinitions, toolDefinitions } from '../definitions.js';
import { unknownArgsAgainstSchema } from '../index.js';
import { checkAdvertisedParameters, checkEffectDeclarations, walkSchemaFields, type AdvertisementContext, type ConformanceProblem } from './effect-conformance.js';
import { declaredSecretFields } from '../registry.js';

const ALL = getAllToolDefinitions();
const BASE = ALL.filter((d) => !d.name.startsWith('user_'));
const TWINS = ALL.filter((d) => d.name.startsWith('user_'));

// Real effects with no resource argument: no field scan reaches them, only the declaration does.
const ARGUMENTLESS_EFFECTS_PINNED_BY_T0 = [
  'web_search', 'spawn_agent',
  'mouse_click', 'mouse_move', 'keyboard_type', 'screen_screenshot',
  'imessage_list_contacts', 'teams_send_message', 'broadcast_to_group',
  'credential_add', 'credential_get', 'credential_update', 'credential_delete', 'credential_list',
  'technique_set_placeholder', 'technique_finalize', 'use_technique',
];
const ARGUMENTLESS_EFFECTS_DERIVED_AT_T1 = [
  'plaud_list_recordings', 'plaud_recent_recordings', 'plaud_search_recordings',
  'plaud_get_recording', 'plaud_get_transcript', 'plaud_get_summary',
  'plaud_get_audio_url', 'plaud_account_info',
  'tunnel', 'screen_broadcast', 'apply_update', 'check_for_update',
  'tts_create', 'music_create', 'video_create',
  'list_techniques', 'publish_technique', 'submit_technique_for_review',
  'delete_technique', 'technique_list_versions', 'technique_read', 'save_technique',
  'update_technique',
];

// The secret-bearing fields, pinned so a new one fails the build instead of leaking.
const DECLARED_SECRET_FIELDS: ReadonlyArray<[string, string]> = [
  ['credential_add', 'credentials'],
  ['credential_update', 'credentials'],
  ['technique_set_placeholder', 'value'],
];

function format(problems: ConformanceProblem[]): string {
  return problems.map((p) => `  ${p.tool} [clause ${p.clause}] ${p.detail}`).join('\n');
}

describe('effects-declaration conformance walk (PHASE-5 T1)', () => {
  // Pins the static, twin and runtime definition counts, so a tool added or dropped moves them.
  it('the census is T0\'s 320 static definitions + T3\'s `shell` + T77b\'s two drafts + DOJO-REPORT\'s `dojo_report` + t200\'s `tool_result_read` + K34\'s `lesson_record` + `dojo_inspect` + `continue_repeating` + `set_daily_limit`, less `technique_acknowledge`, 119 user_ twins, 447 at runtime', () => {
    expect(BASE.length).toBe(328);
    expect(BASE.filter((d) => d.name === 'dojo_inspect')).toHaveLength(1);
    expect(BASE.filter((d) => d.name === 'set_daily_limit')).toHaveLength(1);
    expect(BASE.filter((d) => d.name === 'tool_result_read')).toHaveLength(1);
    expect(BASE.filter((d) => d.name === 'shell')).toHaveLength(1);
    expect(BASE.filter((d) => d.name === 'gmail_draft' || d.name === 'outlook_draft')).toHaveLength(2);
    expect(BASE.filter((d) => d.name === 'dojo_report')).toHaveLength(1);
    expect(TWINS.length).toBe(119);
    expect(ALL.length).toBe(447);
    expect(new Set(ALL.map((d) => d.name)).size).toBe(447);
  });

  it('EVERY definition declares its effects, and every declaration is well formed', () => {
    const problems = ALL.flatMap((def) => checkEffectDeclarations(def));
    expect(problems.length, `${problems.length} conformance problem(s) across ${ALL.length} definitions:\n${format(problems)}`).toBe(0);
  });

  it('no definition is missing the declaration outright', () => {
    const undeclared = ALL.filter((d) => !Array.isArray(d.effects)).map((d) => d.name);
    expect(undeclared, `${undeclared.length} definition(s) carry no effects declaration`).toEqual([]);
  });

  it('the effects with NO resource argument are declared — the class no field scan can reach', () => {
    const byName = new Map(ALL.map((d) => [d.name, d]));
    const missing: string[] = [];
    for (const name of [...ARGUMENTLESS_EFFECTS_PINNED_BY_T0, ...ARGUMENTLESS_EFFECTS_DERIVED_AT_T1]) {
      const def = byName.get(name);
      expect(def, `${name} is pinned as effectful but is not a live tool definition`).toBeDefined();
      if (!def) continue;
      if (!def.effects || def.effects.length === 0) missing.push(name);
    }
    expect(missing, `these tools have a real effect and declare none: ${missing.join(', ')}`).toEqual([]);
  });

  it('the user_ twins INHERIT the declaration through the generation spread', () => {
    const byName = new Map(ALL.map((d) => [d.name, d]));
    const broken: string[] = [];
    let effectfulTwins = 0;
    for (const twin of TWINS) {
      const base = byName.get(twin.name.slice('user_'.length));
      expect(base, `twin ${twin.name} has no base definition`).toBeDefined();
      if (!base) continue;
      if (JSON.stringify(twin.effects ?? null) !== JSON.stringify(base.effects ?? null)) broken.push(twin.name);
      if ((twin.effects?.length ?? 0) > 0) effectfulTwins++;
    }
    expect(broken, `twin(s) whose effects differ from their base: ${broken.join(', ')}`).toEqual([]);
    // 22: twenty write twins plus the two draft twins, whose inherited fs_read is not a send.
    expect(effectfulTwins).toBe(22);
  });

  it('the effect surface is the size T1 derived, and every kind is in use or knowingly absent', () => {
    // The counts are pinned so a lost or gained declaration shows up as arithmetic, not a rumour.
    const effectful = BASE.filter((d) => d.effects.length > 0);
    expect(effectful.length).toBe(129);
    expect(ALL.filter((d) => d.effects.length > 0).length).toBe(151);
    expect(BASE.filter((d) => d.nonEffects).length).toBe(28);

    const kindsInUse = new Set(BASE.flatMap((d) => d.effects.map((e) => e.kind)));
    // Pinned kinds, so a kind that vanishes reads as a deletion rather than a gap.
    expect([...kindsInUse].sort()).toEqual(
      ['applescript', 'fs_delete', 'fs_read', 'fs_write', 'net', 'proc', 'secrets', 'send', 'shell', 'spawn'],
    );
  });

  it('the declared secret fields are exactly the three PHASE-4 T5b derived, and each resolves', () => {
    const found: Array<[string, string]> = [];
    for (const def of BASE) {
      for (const field of declaredSecretFields(def)) found.push([def.name, field]);
    }
    found.sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
    const expected = [...DECLARED_SECRET_FIELDS].sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
    expect(found).toEqual(expected);
  });

  it('a declaration never reaches the wire: no effects/nonEffects/secret key inside any input_schema', () => {
    // The payload and its cache golden hash these three keys, so declaration keys must not join them.
    const leaked = ALL.filter((d) => /"(effects|nonEffects|secret)":/.test(JSON.stringify(d.input_schema))).map((d) => d.name);
    expect(leaked, `declaration keys leaked into the provider payload for: ${leaked.join(', ')}`).toEqual([]);
  });


  const ADVERT_CTX: AdvertisementContext = {
    toolNames: new Set(ALL.map((d) => d.name)),
    declaredByTool: new Map(
      ALL.map((d) => [d.name, new Set(walkSchemaFields(d).map((f) => f.path.split('.').pop()!.replace(/\[\]$/, '')))] as const),
    ),
  };

  it('SURFACE 4 vs 1 — every parameter a description advertises is one the tool declares', () => {
    const problems = ALL.flatMap((def) => checkAdvertisedParameters(def, ADVERT_CTX));
    expect(problems.length, `${problems.length} advertised-vs-declared problem(s) across ${ALL.length} definitions:\n${format(problems)}`).toBe(0);
  });

  it('SURFACE 4 vs 1 — the walk really bites: an invented parameter in a description fails', () => {
    // Negative control: a clause that passes proves nothing unless it can fail.
    const planted = { ...ALL[0], description: 'Set `definitely_not_a_real_param` to true.', advertisedNotDeclared: undefined };
    const problems = checkAdvertisedParameters(planted, ADVERT_CTX);
    expect(problems.map((p) => p.clause)).toContain('9 advertised resolves');
    // A ruling with a reason silences exactly that flag; a stale ruling fails the other way.
    expect(checkAdvertisedParameters({ ...planted, advertisedNotDeclared: { definitely_not_a_real_param: 'planted' } }, ADVERT_CTX)).toEqual([]);
    const stale = checkAdvertisedParameters({ ...ALL[0], advertisedNotDeclared: { never_mentioned_anywhere: 'planted' } }, ADVERT_CTX);
    expect(stale.map((p) => p.clause)).toContain('9b ruling is live');
  });

  it('THE UNKNOWN-ARGUMENT WARNING IS BUILT FROM ALL 438, NOT THE CORE 112', () => {
    expect(toolDefinitions.length).toBe(117);
    expect(ALL.length).toBe(447);

    const core = new Set(toolDefinitions.map((d) => d.name));
    const outsideCore = ALL.filter((d) => !core.has(d.name));
    expect(outsideCore.length).toBe(330);

    // One from each family outside the core, plus a user_ twin, which exists only in the runtime map.
    for (const name of ['gmail_inbox', 'teams_send_message', 'slides_create_presentation', 'pdf_create', 'plaud_account_info', 'credential_list', 'user_gmail_inbox']) {
      const def = ALL.find((d) => d.name === name);
      expect(def, `${name} is expected outside the core 112 and must still be a live definition`).toBeDefined();
      const { declared, extras } = unknownArgsAgainstSchema(name, { definitely_not_declared: 1 });
      expect(declared, `${name}: the warning cannot see this definition at all`).not.toBeNull();
      expect(extras, `${name}: an undeclared argument produced no warning`).toEqual(['definitely_not_declared']);
    }

    // Engine markers are never the model's arguments, and an unknown tool name warns about nothing.
    expect(unknownArgsAgainstSchema('gmail_inbox', { __malformed_args: 'x' }).extras).toEqual([]);
    expect(unknownArgsAgainstSchema('no_such_tool_at_all', { anything: 1 }).declared).toBeNull();
    // The `account` property is injected into four families at module load, so it reads as declared.
    expect(unknownArgsAgainstSchema('gmail_inbox', { account: 'a@b.c' }).extras).toEqual([]);
  });

  it('the recursive walk really recurses — it sees a field two levels down', () => {
    // Negative control: a top-level scan would miss fields nested this deep.
    const saveTechnique = BASE.find((d) => d.name === 'save_technique');
    expect(saveTechnique).toBeDefined();
    const paths = walkSchemaFields(saveTechnique!).map((f) => f.path);
    expect(paths).toContain('dependencies.repos[].url');
    expect(paths).toContain('dependencies.models_or_assets[].destination');
    expect(paths).toContain('files[].path');
  });
});
