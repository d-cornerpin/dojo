// A stand-in imsg that passes the can-it-send probe (its bundle beside it; a bare `send` asks for a recipient).
// `body` is what every other call runs. Planted where the engine looks, in the test home, unless a file is named.
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';

export function plantImsg(body: string, file = path.join(homeDir(), '.dojo', 'bin', 'imsg')): string {
  fs.mkdirSync(path.join(path.dirname(file), 'PhoneNumberKit_PhoneNumberKit.bundle'), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n[ "$*" = send ] && echo "Missing required option: --to" && exit 1\n${body}\n`, { mode: 0o755 });
  return file;
}
