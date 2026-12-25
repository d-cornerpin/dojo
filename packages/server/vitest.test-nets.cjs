// The test nets for every process the suite starts (carried by NODE_OPTIONS `--require`, so plain CommonJS with no
// dependencies): none may start the agent CLI or the real `imsg`/`osascript`, or connect off this machine.
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const { promisify } = require('node:util');

const AGENT_CLI_NET_MESSAGE = 'TEST NET: a test tried to start the real Claude CLI / Agent SDK. Script the in-tree transport (providers/anthropic-sdk.js) instead.';
const NETWORK_NET_MESSAGE = 'TEST NET: a test tried to reach the network';
const MESSAGES_NET_MESSAGE = 'TEST NET: a test tried to run the real iMessage program (imsg or osascript), which texts a real phone. Stub the transport, or put a stand-in from a scratch directory first on process.env.PATH.';

/** Literal loopback only (no host means localhost): a hostname that merely starts with "127." is elsewhere. */
const isThisMachine = (host) => host === undefined || host === null || host === '' || host === 'localhost'
  || /^127(\.\d{1,3}){3}$/.test(host) || host === '::1' || host === '[::1]' || /^::ffff:127(\.\d{1,3}){3}$/i.test(host);

/** The refusing stand-ins, so a name a running shell resolves (`$(…)`, an escaped name) finds them. */
const STAND_IN_DIR = path.join(__dirname, 'test-net-stand-in');
/** PATH with the stand-ins first (once). */
const withTheStandIn = (current) => {
  const parts = String(current ?? '').split(path.delimiter).filter((p) => p && p !== STAND_IN_DIR);
  return [STAND_IN_DIR, ...parts].join(path.delimiter);
};

if (!globalThis.__dojoTestNetsLoaded) {
  globalThis.__dojoTestNetsLoaded = true;

  // ── 1. THE CLI NET ──────────────────────────────────────────────────────────────────────────
  const CLI_PROGRAM = /^claude(\.exe|\.cmd)?$/i;
  const CLI_PACKAGE = /claude-agent-sdk|@anthropic-ai[\\/]claude-code/i;
  const SHELLS = /^(sh|bash|zsh|dash|ksh|cmd(\.exe)?|powershell(\.exe)?|pwsh)$/i;

  // Programs that only start another: the nets look through them, so `env claude` is the CLI.
  const WRAPPERS = /^(env|nohup|exec|command|builtin|time|nice|ionice|stdbuf|nocache|caffeinate|sudo|doas)$/;
  const words = (text) => (String(text).match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^["']|["']$/g, ''));
  /** The program a list of words starts: assignments, wrappers and their options skipped. */
  const programOf = (ws) => {
    let i = 0;
    for (;;) {
      while (i < ws.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[i]) || /^-/.test(ws[i]) || /^\d+$/.test(ws[i]))) i++;
      if (i < ws.length && WRAPPERS.test(path.basename(ws[i]))) { i++; continue; }
      return ws[i] ?? '';
    }
  };
  /** The program each command on a shell line starts (subshell and group brackets stripped). */
  const programsOn = (line) => String(line).split(/&&|\|\||[;|\n]/)
    .map((segment) => programOf(words(segment.trim().replace(/^[({\s]+/, '').replace(/[)}\s]+$/, ''))))
    .filter(Boolean);
  const isTheCli = (program) => typeof program === 'string' && CLI_PROGRAM.test(path.basename(program));

  /** The options object of a child_process call, if it has one. */
  const optionsOf = (args) => args.find((a) => a && typeof a === 'object' && !Array.isArray(a));

  /** Every program a call would start: the file, what a wrapper runs, and each command of a shell line. */
  const programsStarted = (fn, args) => {
    if (fn === 'exec' || fn === 'execSync') return programsOn(args[0]);
    const file = args[0];
    if (typeof file !== 'string') return [];
    const argv = Array.isArray(args[1]) ? args[1].map(String) : [];
    const found = [file];
    if (WRAPPERS.test(path.basename(file))) found.push(programOf(argv));
    if (SHELLS.test(path.basename(file))) {
      const i = argv.findIndex((a) => a === '-c' || a === '/c' || a === '-Command');
      if (i >= 0 && typeof argv[i + 1] === 'string') found.push(...programsOn(argv[i + 1]));
    }
    const options = optionsOf(args);
    if (options && options.shell) found.push(...programsOn([file, ...argv].join(' ')));
    return found.filter(Boolean);
  };

  /** Would this child_process call start the CLI? */
  const startsTheCli = (fn, args) => {
    const strings = args.flatMap((a) => (Array.isArray(a) ? a : [a])).filter((a) => typeof a === 'string');
    if (CLI_PACKAGE.test(strings.join(' '))) return true;   // node running the SDK's own CLI script
    return programsStarted(fn, args).some(isTheCli);
  };

  // ── 3. THE iMESSAGE NET ─────────────────────────────────────────────────────────────────────
  const MESSAGES_PROGRAM = /^(imsg|osascript)$/i;
  const realPath = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const within = (file, dir) => file === dir || file.startsWith(dir + path.sep);
  // Only a stand-in a test planted (a scratch directory, or this package's files) may run as `imsg` or `osascript`.
  // Not seen: one resolved inside `$(…)` on a PATH without the stand-ins, or run by a planted shell script.
  /** Where a test may plant one. */
  const standInRoots = () => [os.tmpdir(), process.env.DOJO_TEST_HOME_ROOT, __dirname].filter(Boolean).map(realPath);
  /** A planted stand-in, never the net's own (reaching that means nothing stubbed the call). */
  const isPlantedStandIn = (file) => !within(file, realPath(STAND_IN_DIR))
    && !file.includes(`${path.sep}node_modules${path.sep}`)
    && standInRoots().some((root) => within(file, root));
  /** The file a program name would run on `pathList`, or null when nothing by that name exists. */
  const resolveOn = (program, pathList, cwd) => {
    if (program.includes('/')) return realPath(path.resolve(cwd ?? process.cwd(), program));
    for (const dir of String(pathList ?? '').split(path.delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, program);
      try { fs.accessSync(candidate, fs.constants.X_OK); if (fs.statSync(candidate).isFile()) return realPath(candidate); } catch { /* not here */ }
    }
    return null;
  };
  /** The shell line(s) a call hands to a shell, where an absolute path may hide inside `$(…)`. */
  const shellLines = (fn, args) => {
    if (fn === 'exec' || fn === 'execSync') return [String(args[0])];
    const argv = Array.isArray(args[1]) ? args[1].map(String) : [];
    const lines = argv.filter((_, i) => i > 0 && ['-c', '/c', '-Command'].includes(argv[i - 1]));
    if (optionsOf(args)?.shell) lines.push([args[0], ...argv].join(' '));
    return lines;
  };
  /** Would this child_process call start the REAL imsg or osascript? */
  const startsARealMessagesProgram = (fn, args) => {
    const options = optionsOf(args);
    // The PATH the child will really get: a handed environment gets the stand-ins first.
    const pathList = options && options.env && typeof options.env === 'object' ? withTheStandIn(options.env.PATH) : process.env.PATH;
    const cwd = options && typeof options.cwd === 'string' ? options.cwd : undefined;
    for (const program of programsStarted(fn, args)) {
      if (!MESSAGES_PROGRAM.test(path.basename(program))) continue;
      const file = resolveOn(program, pathList, cwd);
      // A name found nowhere starts nothing; a path always resolves, so a path is judged as written.
      if (file !== null && !isPlantedStandIn(file)) return true;
    }
    // The dependency script's probe (`--check-imsg <path>`) runs the program it is handed.
    const argv = Array.isArray(args[1]) ? args[1].map(String) : [];
    const probed = argv[argv.indexOf('--check-imsg') + 1];
    if (argv.includes('--check-imsg') && probed) { const file = resolveOn(probed, pathList, cwd); if (file !== null && !isPlantedStandIn(file)) return true; }
    for (const line of shellLines(fn, args)) {
      for (const [, token] of line.matchAll(/(\/[^\s'"`;|&()<>$]*\/(?:imsg|osascript))(?=$|[\s'"`;|&()<>])/gi)) {
        if (fs.existsSync(token) && !isPlantedStandIn(realPath(token))) return true;
      }
    }
    return false;
  };

  /** NODE_OPTIONS that load this file, added to whatever is there. */
  const SELF = __filename;
  const withTheNets = (existing) => {
    const current = typeof existing === 'string' ? existing : '';
    return current.includes(SELF) ? current : `${current} --require ${JSON.stringify(SELF)}`.trim();
  };
  /** A call that hands its child a whole environment of its own still carries the nets. */
  const carryTheNets = (args) => {
    for (const a of args) {
      if (a && typeof a === 'object' && !Array.isArray(a) && a.env && typeof a.env === 'object') {
        a.env = { ...a.env, NODE_OPTIONS: withTheNets(a.env.NODE_OPTIONS), PATH: withTheStandIn(a.env.PATH) };
      }
    }
  };

  // The stand-ins go first on this process's PATH.
  process.env.PATH = withTheStandIn(process.env.PATH);

  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    const real = childProcess[name];
    const guard = (args) => {
      const line = () => args.flatMap((a) => (Array.isArray(a) ? a : [a])).filter((a) => typeof a === 'string').join(' ').slice(0, 120);
      if (startsTheCli(name, args)) throw new Error(`${AGENT_CLI_NET_MESSAGE} (child_process.${name}: ${line()})`);
      if (startsARealMessagesProgram(name, args)) throw new Error(`${MESSAGES_NET_MESSAGE} (child_process.${name}: ${line()})`);
      carryTheNets(args);
    };
    childProcess[name] = function netted(...args) { guard(args); return real.apply(this, args); };
    // `exec` and `execFile` carry their own promised form, which answers {stdout, stderr}: keep it, netted.
    const promised = real[promisify.custom];
    if (promised) childProcess[name][promisify.custom] = function (...args) {
      try { guard(args); } catch (err) { return Promise.reject(err); }
      return promised.apply(this, args);
    };
  }
  syncBuiltinESMExports();   // the SDK's own `import { spawn }` sees the netted function too
  process.env.NODE_OPTIONS = withTheNets(process.env.NODE_OPTIONS);

  // ── 2. THE NETWORK NET ──────────────────────────────────────────────────────────────────────
  /** Where a `connect` call is going: `{ path }` for a local socket, else `{ host, port }`. */
  const destination = (args) => {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (first && typeof first === 'object') return { path: first.path, host: first.host, port: first.port };
    if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/.test(first))) {
      return { host: typeof args[1] === 'string' ? args[1] : undefined, port: first };
    }
    if (typeof first === 'string') return { path: first };
    return {};
  };
  const realConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function nettedConnect(...args) {
    const to = destination(args);
    if (!to.path && !isThisMachine(to.host)) {
      const err = new Error(`${NETWORK_NET_MESSAGE} (${to.host}:${to.port}). Start a local server, or script the call.`);
      process.nextTick(() => this.destroy(err));
      return this;
    }
    return realConnect.apply(this, args);
  };
}

module.exports = { AGENT_CLI_NET_MESSAGE, NETWORK_NET_MESSAGE, MESSAGES_NET_MESSAGE, isThisMachine, STAND_IN_DIR };
