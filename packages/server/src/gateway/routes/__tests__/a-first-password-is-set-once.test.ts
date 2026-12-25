// Two first sign-ins that overlap while their passwords are hashed: one password is kept, and only its sender
// gets a session.
import { describe, it, expect } from 'vitest';

import { authRouter } from '../auth.js';

const login = (password: string): Response | Promise<Response> => authRouter.request('/login', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }),
});

describe('two first sign-ins at once', () => {
  it('let one in and tell the other that a password was just set', async () => {
    const answers = await Promise.all([login('one-password'), login('another-password')]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const winner = answers[0].status === 200 ? 'one-password' : 'another-password';
    expect((await login(winner)).status).toBe(200);
  });
});
