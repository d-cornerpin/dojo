// Appends the chosen style to `## Communication Style` and the owner's rules to `## Rules` (the last section,
// which extractMarkdownSection carries to sub-agents); `{{agent_name}}` stays for assembly time.

import { DEFAULT_SOUL_MD } from './templates.js';

export interface OobeSoulFields {
  readonly communicationStyle?: string;
  readonly rules?: string;
}

// Keys match the style radios in `dashboard/src/pages/Setup.tsx`; an unknown value falls back to `balanced`.
export const OOBE_STYLE_GUIDES: Readonly<Record<string, string>> = {
  casual:
    '- Be casual and relaxed. Use contractions, humor when appropriate.\n- Keep things light but stay helpful.',
  balanced:
    '- Be direct and concise. Skip filler.\n- Match the user\'s energy — casual is fine, don\'t be overly formal.',
  formal:
    '- Be professional and precise.\n- Use clear, structured language. Avoid slang.',
};

// The shipped soul heading: a rename in `templates.ts` silently no-ops the insertion (the test checks it).
const RULES_HEADING = '\n## Rules\n';

export function composePrimarySoul(fields: OobeSoulFields, base: string = DEFAULT_SOUL_MD): string {
  const asked = fields.communicationStyle ?? '';
  const style = (Object.hasOwn(OOBE_STYLE_GUIDES, asked) ? OOBE_STYLE_GUIDES[asked] : undefined) ?? OOBE_STYLE_GUIDES.balanced;
  const extraRules = (fields.rules ?? '').trim();

  if (!base.includes(RULES_HEADING)) return base;
  const soul = base.replace(RULES_HEADING, () => `${style}\n${RULES_HEADING}`);
  return extraRules ? `${soul.trimEnd()}\n${extraRules}\n` : soul;
}
