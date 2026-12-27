// The panel's view of the agent's browser ends with the sign-in it was opened under.
import { expect, it } from 'vitest';
import { Hono } from 'hono';
import bcrypt from 'bcrypt';
import { browserPages } from './browser-pages.js';

const { open } = await browserPages({ '/': '' });
const { browserRouter } = await import('../../../gateway/routes/browser.js');
const { authRouter } = await import('../../../gateway/routes/auth.js');
const { setDashboardPassword } = await import('../../../config/loader.js');
const app = new Hono();
app.route('/browser', browserRouter);
app.route('/auth', authRouter as never);

const post = (device: string, path: string, body: unknown = {}) => app.request(path, {
  method: 'POST', body: JSON.stringify(body),
  headers: { Origin: 'http://localhost', Host: 'localhost', 'Content-Type': 'application/json', Cookie: 'csrf=' + device },
});
async function takeOver() {
  await open('/');
  const { data } = await (await post('phone', '/browser/control', { op: 'connect', take: true })).json() as { data: { id: string } };
  const ask = (body: object) => post('phone', '/browser/control', body).then((r) => r.status);
  expect(await ask({ op: 'controls', id: data.id })).toBe(200);
  return { view: () => ask({ op: 'controls', id: data.id }), recover: () => ask({ op: 'connect', take: true, recover: data.id }) };
}

it('ends for the device that signs out, and not for another one', async () => {
  const phone = await takeOver();
  await post('laptop', '/auth/logout');
  expect(await phone.view()).toBe(200);
  await post('phone', '/auth/logout');
  expect(await phone.view()).toBe(409);
  expect(await phone.recover()).toBe(409);
});

it('ends for every device when the password changes', async () => {
  setDashboardPassword(await bcrypt.hash('old-password', 4));
  const phone = await takeOver();
  const changed = await post('laptop', '/auth/change-password', { currentPassword: 'old-password', newPassword: 'new-password' });
  expect(changed.status).toBe(200);
  expect(await phone.view()).toBe(409);
  expect(await phone.recover()).toBe(409);
});
