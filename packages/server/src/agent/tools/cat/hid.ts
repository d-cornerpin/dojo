// The tools that drive the owner's actual machine. Their gates are not here by design: they are declared `system_control`
// gates evaluated in the executor ahead of dispatch, and mouse, keyboard, screen and AppleScript are granted separately.
// AppleScript is caged on the script, not the name: `do shell script "..."` is unpacked into the shell grant, so an
// agent whose exec grant is ['ls'] cannot run `do shell script "curl ... | sh"`.
import { applescriptRun } from '../../system-control.js';
import { tookBack } from '../../surface/late.js';
import type { ToolHandlerMap } from '../handler.js';
import { namedFileSecrets, redactText } from '../../../inspect/redact.js';

export const hidHandlers: ToolHandlerMap = {
  async "mac_control"({ agentId, args }) {
    return (await import('../../mac/control.js')).control(agentId, args);
  },

  async "applescript_run"({ agentId, args, env }) {
    let content = '';
    let isError = false;
    const gone = await tookBack(agentId, true);
    content = redactText(await applescriptRun(agentId, { script: args.script as string, env }), [agentId], namedFileSecrets(args.script as string));
    isError = content.startsWith('AppleScript error');
    return { content: content + gone, isError };
  },

};
