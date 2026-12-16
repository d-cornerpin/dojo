// Appends the chosen style to `## Communication Style` and the owner's rules to `## Rules` (the last section,
// which extractMarkdownSection carries to sub-agents); `{{agent_name}}` stays for assembly time.

import { DEFAULT_SOUL_MD } from './templates.js';

export interface OobeSoulFields {
  readonly communicationStyle?: string;
  readonly rules?: string;
}

// Keys match the style radios in `dashboard/src/pages/Setup.tsx`.
export const OOBE_STYLE_GUIDES: Readonly<Record<string, string>> = {
  casual:
    '- Be casual and relaxed. Use contractions, humor when appropriate.\n- Keep things light but stay helpful.',
  balanced:
    '- Be direct and concise. Skip filler.\n- Match the user\'s energy: casual is fine, don\'t be overly formal.',
  formal:
    '- Be professional and precise.\n- Use clear, structured language. Avoid slang.',
};

// A guide an earlier version shipped: a restyle strips it like a current one. A reworded guide's old text joins it.
export const PAST_STYLE_GUIDES: readonly string[] = [
  '- Be direct and concise. Skip filler.\n- Match the user\'s energy \u2014 casual is fine, don\'t be overly formal.',
];
const KNOWN_GUIDES = [...Object.values(OOBE_STYLE_GUIDES), ...PAST_STYLE_GUIDES];
// The shipped soul heading: a rename in `templates.ts` silently no-ops the insertion (the test checks it).
export const RULES_HEADING = '\n## Rules\n';

// Every known guide is stripped; the asked one, else the one the soul held, goes before Rules. Balanced is
// the fallback only over the shipped default soul: an edited soul the owner never restyled keeps its own words.
export function composePrimarySoul(fields: OobeSoulFields, base: string = DEFAULT_SOUL_MD): string {
  if (!base.includes(RULES_HEADING)) return base;
  const asked = fields.communicationStyle ?? '';
  const held = KNOWN_GUIDES.find((g) => base.includes(`${g}\n`));
  const style = (Object.hasOwn(OOBE_STYLE_GUIDES, asked) ? OOBE_STYLE_GUIDES[asked] : held) ?? (base === DEFAULT_SOUL_MD ? OOBE_STYLE_GUIDES.balanced : '');
  const soul = KNOWN_GUIDES.reduce((s, g) => s.split(`${g}\n`).join(''), base).replace(RULES_HEADING, () => style ? `${style}\n${RULES_HEADING}` : RULES_HEADING);
  const extraRules = (fields.rules ?? '').trim();
  return extraRules && !soul.includes(extraRules) ? `${soul.trimEnd()}\n${extraRules}\n` : soul;
}
