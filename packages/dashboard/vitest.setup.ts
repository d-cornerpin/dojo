// What every dashboard test gets, run in each worker before the code under test is imported.
// `fetch` throws, so no test reaches a live server: mock the module that owns the call (`../lib/api`).
// `getContext` returns null, as a browser does without WebGL (the orb must survive that).
// `localStorage` starts empty, so there is no token and no socket is opened.

import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

const NETWORK_REFUSED =
  'NETWORK TRIPWIRE: a dashboard test called fetch().\n' +
  '  Component tests must drive a MOCKED door, never a live server: a test that\n' +
  '  passes because :3001 happened to be up is not a test. Mock the module that\n' +
  '  owns the call, `vi.mock("../lib/api")`, which is also what lets the test\n' +
  '  assert what the component SENT.';

globalThis.fetch = (() => { throw new Error(NETWORK_REFUSED); }) as unknown as typeof fetch;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).HTMLCanvasElement.prototype.getContext = () => null;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  // This suite runs without globals, so Testing Library cannot register its own cleanup.
  cleanup();
  vi.restoreAllMocks();
  // A test that opts out of the tripwire uses `vi.stubGlobal('fetch', ...)`; this stops it leaking.
  vi.unstubAllGlobals();
});

// Text typed and kept outside a page must not reach the next test.
afterEach(async () => { (await import('./src/hooks/useDraft')).forgetDrafts(); });
