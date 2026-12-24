// ESLint config for `npm run lint`. Scope is packages/server/src, tests excluded
// because the server tsconfig excludes them and the type-aware rules need every
// linted file to belong to that project. Rules are `warn` except the fs/proc
// import restriction, which is an error outside its named exceptions.
import tseslint from 'typescript-eslint';
import { EFFECT_IMPORT_EXCLUDED_FILES } from './deploy/checks/effect-import-exclusions.mjs';

// Node builtins that reach the filesystem or spawn processes. Everything an agent
// can reach does its fs/proc work through `agent/effects/*`, behind the per-call
// capability the executor's gate loop mints. The exceptions are a NAMED LIST with a
// reason each, imported above.
const RESTRICTED_EFFECT_MODULES = [
  'fs',
  'node:fs',
  'fs/promises',
  'node:fs/promises',
  'child_process',
  'node:child_process',
];

export default [
  {
    // Never lint build output, deps, or the packaged deploy tree.
    ignores: ['**/node_modules/**', '**/dist/**', 'deploy/dist/**'],
  },
  {
    files: ['packages/server/src/**/*.ts'],
    ignores: ['packages/server/src/**/__tests__/**', 'packages/server/src/**/*.test.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        // Type-aware linting: no-floating-promises cannot work without it.
        // A misconfigured project here reports ZERO findings silently.
        project: ['./packages/server/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
    },
    linterOptions: {
      // The tree already carries 52 `eslint-disable` comments (written before
      // this config existed; every one of them names a rule this config does not
      // enable). Reporting each as "unused" would put 52 findings about a MISSING
      // config into a report that is supposed to describe the CODE.
      reportUnusedDisableDirectives: 'off',
    },
    rules: {
      // A promise nobody awaits is a turn that ends before its work does: the
      // exact shape of "it said it sent the message and nothing arrived".
      '@typescript-eslint/no-floating-promises': 'warn',

      // fs/proc reached directly instead of through the effect facade.
      //
      // An ERROR: nothing an agent can reach touches fs/proc except through the
      // facade. The exceptions are the named list in
      // `deploy/checks/effect-import-exclusions.mjs`, and a list because a computed
      // set cannot express what a call acts on.
      'no-restricted-imports': [
        'error',
        {
          paths: RESTRICTED_EFFECT_MODULES.map((name) => ({
            name,
            message:
              'Direct fs/proc access from a module an agent can reach. Perform the work through `agent/effects/fs.ts` ' +
              'or `agent/effects/proc.ts`, which do it only on a resource the per-call capability names: the tool ' +
              'declares the effect, the gate loop resolves it, the facade carries it. If this really is platform ' +
              'machinery no agent can influence, add it to deploy/checks/effect-import-exclusions.mjs WITH ITS ' +
              'REASON; that edit is meant to be seen and reviewed.',
          })),
        },
      ],

      // A `let` that is never reassigned reads as "this changes" and it does not.
      'prefer-const': 'warn',

      // `x === "a" || "b"`, `!x && y === undefined`: expressions with a constant
      // result. Always a bug, never a style opinion.
      'no-constant-binary-expression': 'warn',

      // Empty blocks, catch blocks included (allowEmptyCatch stays false): a
      // swallowed error is how a failure becomes a silence.
      'no-empty': 'warn',
    },
  },
  {
    // ── THE NAMED EXCEPTIONS ──
    //
    // These files keep the import ON PURPOSE, each for a reason written beside
    // it in `deploy/checks/effect-import-exclusions.mjs`. The severity drops to
    // `warn` rather than `off` so `npm run lint` still lists them.
    files: EFFECT_IMPORT_EXCLUDED_FILES.map((f) => `packages/server/src/${f}`),
    rules: {
      'no-restricted-imports': [
        'warn',
        {
          paths: RESTRICTED_EFFECT_MODULES.map((name) => ({
            name,
            message:
              'Named exception, counted but not refused: see deploy/checks/effect-import-exclusions.mjs for this ' +
              "file's class, its reason, and (for an honest label) the residual it carries.",
          })),
        },
      ],
    },
  },
];
