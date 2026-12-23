// The names check refuses something personal at commit, at push and at release, says where, and prints no
// value whole; clean work passes. Real git with the tracked hooks installed, in a scratch clone with a scratch
// remote. Every value is made up, and written in pieces so that this file passes the check itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CHECK = 'deploy/checks/check-no-personal-names.mjs';
const COPIED = [CHECK, 'deploy/checks/check-bytes.mjs', 'scripts/install-hooks.sh', 'scripts/hooks/pre-commit', 'scripts/hooks/commit-msg',
  'scripts/hooks/pre-push', 'packages/server/src/config/platform.ts', 'packages/server/src/report/repo.ts'];
const TRAILER = '\n\nPreflight-Feature: scratch';
const PHONE = ['646', '867', '5309'];
const SHAPES = {
  'phone-number': `call (${PHONE[0]}) ${PHONE[1]}-${PHONE[2]}`,
  'email-address': ['pat.doe', 'somewhere.net'].join('@'),
  'home-path-username': ['', 'Users', 'qwertyuser', 'notes'].join('/'),
  'secret-key': `ghp_${'aB3d'.repeat(9)}`,
};

/** A clone with the hooks installed and one published commit; `listed` are the lines of its never-publish file. */
function scratch(t, listed = ['# made up', 'zork@example.com', PHONE.join('')]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-names-points-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'repo');
  const env = { ...process.env, HOME: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(env)) if (/^(GIT_(DIR|INDEX_FILE|WORK_TREE|AUTHOR.*|COMMITTER.*)|DOJO_NEVER_PUBLISH)$/.test(k)) delete env[k];
  const run = (cmd, args, cwd = root) => {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const git = (...a) => run('git', a);
  const ok = (r) => { assert.equal(r.status, 0, r.out); return r; };
  const refused = (r, kind) => {
    assert.notEqual(r.status, 0, `${kind} passed`);
    assert.match(r.out, new RegExp(kind));
    for (const v of Object.values(SHAPES)) assert.ok(!r.out.includes(v), 'the value is printed whole');
    return r;
  };
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  for (const rel of COPIED) { write(rel, ''); fs.copyFileSync(path.join(REPO, rel), path.join(root, rel)); }
  const list = path.join(dir, 'never-publish.txt');
  fs.writeFileSync(list, `${listed.join('\n')}\n`);
  ok(run('git', ['init', '-q', '--bare', 'remote.git'], dir));
  ok(git('init', '-q', '-b', 'work'));
  ok(git('config', 'user.name', 'Scratch Clone'));
  ok(git('config', 'user.email', 'zz-clone@users.noreply.github.com'));
  ok(git('remote', 'add', 'origin', path.join(dir, 'remote.git')));
  const commit = (text, message = 'a change', ...flags) => {
    write('notes.md', text);
    ok(git('add', '-A'));
    return git('commit', '-q', ...flags, '-m', message + TRAILER);
  };
  ok(commit('clean\n'));
  ok(git('push', '-q', 'origin', 'work'));
  ok(run('sh', ['scripts/install-hooks.sh', list]));
  return { dir, root, list, run, git, ok, refused, write, commit };
}

test('a commit is refused for each shape in a staged line or in its message, and a clean one passes', (t) => {
  const s = scratch(t);
  for (const [kind, value] of Object.entries(SHAPES)) {
    const want = kind === 'phone-number' ? 'never-publish, value 2' : kind;   // the listed value speaks first
    assert.match(s.refused(s.commit(`${value}\n`), want).out, /notes\.md\n\s+:1 /);
    assert.match(s.refused(s.commit('clean\n', `fix ${value}`, '--allow-empty'), want).out, /the commit message/);
  }
  s.refused(s.commit(`+1 ${PHONE.join('.').replace('867', '868')}\n`), 'phone-number');
  s.refused(s.commit('mail ZORK%40example.com\n'), 'never-publish, value 1');
  s.write(`${SHAPES['email-address']}.txt`, 'x\n');
  s.refused(s.commit('clean\n'), 'email-address');
  fs.rmSync(path.join(s.root, `${SHAPES['email-address']}.txt`));
  s.ok(s.commit('call +12025550100 or write to user@example.com\n'));
});

test('a push is refused for what an unchecked commit, merge, tag or author line holds, on every ref', (t) => {
  const s = scratch(t);
  const value = SHAPES['email-address'];
  const push = (...refs) => s.git('push', 'origin', ...refs);
  const branch = (name) => s.ok(s.git('checkout', '-q', '-b', name, 'origin/work'));

  branch('line');
  s.ok(s.commit(`${value}\n`, 'added', '--no-verify'));
  s.ok(s.commit('clean again\n', 'taken out', '--no-verify'));
  assert.match(s.refused(push('line'), 'email-address').out, /notes\.md \(commit \w{9}\)/);

  branch('message');
  s.ok(s.commit('m\n', `ask ${value}`, '--no-verify'));
  assert.match(s.refused(push('message'), 'email-address').out, /commit \w{9}, message\n\s+:1 /);

  branch('author');
  s.ok(s.commit('a\n', 'authored', '--no-verify', `--author=Pat <${value}>`));
  s.refused(push('author'), 'email-address');

  branch('merged');
  s.ok(s.commit('left\n'));
  s.ok(s.git('checkout', '-q', '-b', 'other', 'origin/work'));
  s.write('other.md', 'right\n');
  s.ok(s.git('add', '-A'));
  s.ok(s.git('commit', '-q', '-m', `right${TRAILER}`));
  s.ok(s.git('merge', '-q', '--no-commit', '--no-ff', 'merged'));
  s.write('other.md', `${value}\n`);
  s.ok(s.git('add', '-A'));
  s.ok(s.git('commit', '-q', '--no-verify', '-m', `merge${TRAILER}`));
  s.refused(push('other'), 'email-address');

  s.ok(s.git('tag', '-a', 'v0.0.1', '-m', `thanks to ${value}`, 'origin/work'));
  assert.match(s.refused(push('--tags'), 'email-address').out, /tag refs\/tags\/v0\.0\.1/);
  assert.equal(s.git('ls-remote', 'origin').out.trim().split('\n').length, 1, 'a refused push published something');

  branch('clean');
  s.ok(s.commit('fine\n'));
  s.ok(s.git('tag', '-a', 'v0.0.2', '-m', 'fine'));
  s.ok(push('clean', 'v0.0.2'));
  s.ok(push('--delete', 'clean'));
});

test('the hooks read a worktree on a branch that lacks the check', (t) => {
  const s = scratch(t);
  s.ok(s.git('checkout', '-q', '--orphan', 'old'));
  s.ok(s.git('rm', '-rq', '--cached', '.'));
  s.ok(s.git('add', 'deploy/checks/check-bytes.mjs', 'notes.md'));
  s.ok(s.git('commit', '-q', '-m', `old${TRAILER}`));
  s.ok(s.git('checkout', '-qf', 'work'));
  const tree = path.join(s.dir, 'tree');
  s.ok(s.git('worktree', 'add', '-q', tree, 'old'));
  assert.ok(!fs.existsSync(path.join(tree, CHECK)));
  fs.writeFileSync(path.join(tree, 'notes.md'), `${SHAPES['email-address']}\n`);
  const commit = () => s.run('git', ['commit', '-qam', `x${TRAILER}`], tree);
  s.refused(commit(), 'email-address');
  fs.writeFileSync(path.join(tree, 'notes.md'), 'see github.com/d-cornerpin/dojo\n');
  s.ok(commit());
});

test('a release is refused for its notes or an unpublished commit, and clean ones pass', (t) => {
  const s = scratch(t);
  const notes = path.join(s.dir, 'notes.md');
  const release = () => s.run(process.execPath, [CHECK, '--release', notes]);
  fs.writeFileSync(notes, 'Calls are clearer.\n');
  s.ok(release());
  fs.writeFileSync(notes, `Thanks to ${SHAPES['email-address']}.\n`);
  assert.match(s.refused(release(), 'email-address').out, /the release notes\n\s+:1 /);
  fs.writeFileSync(notes, 'Calls are clearer.\n');
  s.ok(s.commit('x\n', `ask ${SHAPES['email-address']}`, '--no-verify'));
  assert.match(s.refused(release(), 'email-address').out, /commit \w{9}, message/);
});

test('a never-publish file that is gone or was never configured refuses a commit and a push', (t) => {
  const s = scratch(t);
  fs.rmSync(s.list);
  assert.match(s.refused(s.commit('fine\n'), 'missing or empty').out, /never-publish/);
  s.ok(s.git('config', '--unset', 'dojo.neverPublish'));
  s.refused(s.commit('fine\n'), 'no never-publish file is configured');
  s.ok(s.git('commit', '-q', '--no-verify', '-m', `fine${TRAILER}`));
  s.refused(s.git('push', 'origin', 'work'), 'no never-publish file is configured');
});

test('the listed author address passes on an author line only, at commit and at push', (t) => {
  const own = ['own.person', 'somewhere.net'].join('@');
  const s = scratch(t, [`author ${own}`]);
  s.ok(s.commit('a\n', 'authored', `--author=Own <${own}>`));
  s.ok(s.git('tag', '-a', 'v0.0.1', '-m', 'fine'));
  s.ok(s.git('-c', `user.email=${own}`, 'tag', '-a', 'v0.0.2', '-m', 'fine'));
  s.ok(s.git('push', 'origin', 'work', 'v0.0.1', 'v0.0.2'));
  s.refused(s.commit(`${own}\n`), 'never-publish, value 1');
  s.refused(s.commit('b\n', `ask <${own}>`), 'never-publish, value 1');
  s.refused(s.commit('c\n', 'other', `--author=Pat <${SHAPES['email-address']}>`), 'email-address');
});

test('a line with a byte that is not UTF-8 is still read for shapes', (t) => {
  const s = scratch(t);
  s.refused(s.commit(Buffer.from(`Andr\xe9 (212) ${PHONE[1]}-${PHONE[2]}\n`, 'latin1')), 'phone-number');
});

test('a push reads the commit it sends, not the clean one a replace ref shows in its place', (t) => {
  const s = scratch(t);
  s.ok(s.commit(`${SHAPES['email-address']}\n`, 'bad', '--no-verify'));
  const bad = s.git('rev-parse', 'HEAD').out.trim();
  s.ok(s.git('checkout', '-q', '-b', 'good', 'origin/work'));
  s.ok(s.commit('good\n'));
  s.ok(s.git('replace', bad, 'good'));
  s.refused(s.git('push', 'origin', 'work'), 'email-address');
});

test('a push is refused for a tag on a file, which nothing could read', (t) => {
  const s = scratch(t);
  s.write('blob.txt', `${SHAPES['email-address']}\n`);
  s.ok(s.git('tag', '-a', 'loose', '-m', 'fine', s.ok(s.git('hash-object', '-w', 'blob.txt')).out.trim()));
  assert.match(s.refused(s.git('push', 'origin', 'loose'), 'unread-tip').out, /tag refs\/tags\/loose/);
});

test('a number is refused however it is spaced, and the login name in a path written with dashes', (t) => {
  const s = scratch(t, ['zork@example.com']);
  const [a, b, c] = ['212', PHONE[1], PHONE[2]];
  for (const written of [`${a} - ${b} - ${c}`, `${a} \u2013 ${b} \u2013 ${c}`, `${a}\u00a0${b}\u00a0${c}`, `${a}/${b}/${c}`,
    ['+49', '30', '9018', '2000'].join(' ')]) {
    s.refused(s.commit(`${written}\n`), 'phone-number');
  }
  s.refused(s.commit(`projects/-Users-${os.userInfo().username}-code\n`), 'derived-identity');
});

test('a number is refused when wrapped, wide, encoded or after a label, and a count before a date passes', (t) => {
  const s = scratch(t);
  const n = `212${PHONE[1]}${PHONE[2]}`;
  s.refused(s.commit('w\n', `ring ${PHONE[0]}-${PHONE[1]}-\n${PHONE[2]}`), 'never-publish, value 2');
  s.refused(s.commit(`${PHONE.join(' '.repeat(6))}\n`), 'never-publish, value 2');
  s.refused(s.commit(`${PHONE.join('&nbsp;')}\n`), 'never-publish, value 2');
  for (const written of [`From=%2B1${n}`, `imessage-+1${n}`, `sms_${n}`, `call-${n}.wav`]) s.refused(s.commit(`${written}\n`), 'phone-number');
  s.refused(s.commit(`${SHAPES['email-address'].replace('@', '%40')}\n`), 'email-address');
  for (const slash of ['%2F', '\\/']) s.refused(s.commit(`${SHAPES['home-path-username'].replaceAll('/', slash)}\n`), 'home-path-username');
  s.ok(s.commit('+12 (2026-12-22, two files) and +24883 -12000, net\n'));
});
