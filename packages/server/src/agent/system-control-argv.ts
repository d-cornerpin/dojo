// HID argument vectors: builders turn tool arguments into argv vectors.
// Nothing here reaches a shell: `system-control.ts` spawns these directly, so a
// model-chosen string is one inert argument, never parsed. No escaping exists
// here and that is the design: bytes reach the program, not a parser.
// Key combos are built PRE-SPLIT: cliclick takes `kd:cmd t:c ku:cmd`
// as SEPARATE arguments, so the splitting is explicit data, not the shell's job.
// These functions are PURE: no process, no fs, no logger, so tests can pin the
// vectors (injection included) without running one.

/** cliclick's click verbs, by the tool's `click_type`. */
const CLICK_VERB: Readonly<Record<string, string>> = {
  left: 'c',
  right: 'rc',
  double: 'dc',
};

/** A whole screen position; cliclick reads a bare minus as a step from where the mouse is, `=-5` as the place. */
const place = (n: number): string => `${Math.round(n) < 0 ? '=' : ''}${Math.round(n)}`;

/** `mouse_click` argv: one element, e.g. `['c:10,21']`; coordinates round to integers. */
export function clickArgv(x: number, y: number, clickType = 'left'): string[] {
  const verb = CLICK_VERB[clickType] ?? CLICK_VERB.left;
  return [`${verb}:${place(x)},${place(y)}`];
}

/** `mouse_move` → e.g. `['m:3,5']`. */
export function moveArgv(x: number, y: number): string[] {
  return [`m:${place(x)},${place(y)}`];
}

/** The keys that have a name, by what a caller writes: each value is cliclick's own name for it. */
const NAMED_KEYS: Readonly<Record<string, string>> = {
  'return': 'return', 'enter': 'return', 'escape': 'esc', 'esc': 'esc', 'tab': 'tab', 'space': 'space',
  'delete': 'delete', 'backspace': 'delete', 'home': 'home', 'end': 'end', 'pageup': 'page-up', 'pagedown': 'page-down',
  'arrow-up': 'arrow-up', 'arrow-down': 'arrow-down', 'arrow-left': 'arrow-left', 'arrow-right': 'arrow-right',
  'up': 'arrow-up', 'down': 'arrow-down', 'left': 'arrow-left', 'right': 'arrow-right',
  'f1': 'f1', 'f2': 'f2', 'f3': 'f3', 'f4': 'f4', 'f5': 'f5',
};

/** A named key is pressed by its name; else one character is typed (`t:`) and anything longer is `kp:`. */
function finalKeyArg(key: string): string {
  const named = NAMED_KEYS[key];
  if (named) return `kp:${named}`;
  return key.length === 1 ? `t:${key}` : `kp:${key}`;
}

/** A combo as SEPARATE argv elements (modifiers down, key, modifiers up), or null when it is no key. */
export function keyComboArgv(keyCombo: string): string[] | null {
  const combo = keyCombo.toLowerCase();
  const modifiers: string[] = [];
  let finalKey = '';
  for (const part of combo.split('+')) {
    if (part === 'cmd' || part === 'command') modifiers.push('cmd');
    else if (part === 'ctrl' || part === 'control') modifiers.push('ctrl');
    else if (part === 'alt' || part === 'option' || part === 'opt') modifiers.push('alt');
    else if (part === 'shift') modifiers.push('shift');
    else finalKey = part;
  }
  if (!finalKey || (modifiers.length === 0 && !NAMED_KEYS[combo])) return null;
  const down = modifiers.map((m) => `kd:${m}`);
  const up = [...modifiers].reverse().map((m) => `ku:${m}`);
  return [...down, finalKeyArg(finalKey), ...up];
}

/** Text is ONE element: `['t:<text>']`. No escaping, and no shell to escape out of. */
export function typeTextArgv(text: string): string[] {
  return [`t:${text}`];
}

export function screencaptureArgv(
  outPath: string,
  region: { x: number; y: number; width: number; height: number } | null,
  windowId?: number,
): string[] {
  // With a window: that one window, no shadow capture (-o). Without: full screen.
  if (windowId !== undefined) return ['-x', '-o', `-l${windowId}`, outPath];
  const argv = ['-x'];
  if (region) argv.push(`-R${region.x},${region.y},${region.width},${region.height}`);
  argv.push(outPath);
  return argv;
}
