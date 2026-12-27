import { expect, it } from 'vitest';
import { browserPages } from './browser-pages.js';

const said = '<p id="said">nothing pressed</p><script>function say(t){document.getElementById("said").textContent="pressed "+t}</script>';
const people = said + '<ul id="l"></ul><script>const row=(n)=>"<li>"+n+" <button onclick=\'say(this.parentNode.firstChild.data)\'>Delete</button></li>";l.innerHTML=["Alice","Bob","Cleo","Zoe"].map(row).join("");' +
  // The rows stay and their words move, as in a list that reuses its rows.
  'const move=()=>{const t=[...l.children].map(e=>e.firstChild.data);t.unshift(t.pop());[...l.children].forEach((e,i)=>{e.firstChild.data=t[i]})}</script>';
const { act, open, page, ref } = await browserPages({
  '/people': people,
  '/clock': said + '<ul><li><span id="c">10 s left</span> <button onclick="say(1)">Buy</button></li></ul>',
  '/item': said + '<ul><li>Record <button onclick="say(location.search)">Delete</button></li></ul>',
  '/frame': said + '<iframe name="f" src="/file1"></iframe>',
  '/file1': '<button onclick="parent.say(\'file 1\')">Delete</button>',
  '/file2': '<button onclick="parent.say(\'file 2\')">Delete</button>',
  '/advert': said + '<button onclick="say(\'main\')">Buy now</button><iframe name="f" src="/file1"></iframe><iframe name="ad" src="/clock"></iframe>',
  '/boxes': said + '<div id="b"></div><script>const show=(...n)=>{b.innerHTML=n.map(x=>"<div>"+x+" <button onclick=\'say(this.parentNode.firstChild.data)\'>Ship</button></div>").join("")};show("B1","B2","B3")</script>',
  '/next': said + '<div id="b"></div><script>const show=(n)=>{b.innerHTML="<div>"+n+" <button onclick=\'say(this.parentNode.firstChild.data)\'>Ship</button></div>"};show("B2")</script>',
  '/twins': said + '<ul id="b"></ul><script>const show=(...n)=>{b.innerHTML=n.map(x=>"<li>Seat <button onclick=\'say("+x+")\'>Take</button></li>").join("")};show(1,2,3)</script>',
  '/board': said + '<ul id="b"></ul><script>const show=(...n)=>{b.innerHTML=n.map(x=>"<li>"+x+" <button onclick=\'say(this.parentNode.firstChild.data)\'>Ship</button></li>").join("")};show("B1","B2","B3")</script>',
});
const pressed = () => page().locator('#said').innerText();

it('refuses a moved row each time, also after it was warned about once', async () => {
  const bob = ref(await open('/people'), 'Bob');
  await page().evaluate('move()');
  expect(await act({ action: 'click', ref: bob })).toContain('CHANGED');
  const alice = ref(await act({ action: 'state' }), 'Alice');
  await page().evaluate('move()');
  expect(await act({ action: 'click', ref: alice })).toContain('CHANGED');
  expect(await act({ action: 'click', ref: alice })).toContain('CHANGED');
  expect(await pressed()).toBe('nothing pressed');
});

it('lets the second try through beside words that only tick', async () => {
  let buy = ref(await open('/clock'), 'Buy');
  await page().evaluate('c.textContent="9 s left"');
  expect(await act({ action: 'click', ref: buy })).toContain('CHANGED');
  buy = ref(await act({ action: 'state' }), 'Buy');
  await page().evaluate('c.textContent="8 s left"');
  await act({ action: 'click', ref: buy });
  expect(await pressed()).toBe('pressed 1');
});

it('refuses the control of another record, another file, another plain box or an equal row', async () => {
  let old = ref(await open('/item?id=1'), 'Delete');
  await page().evaluate('location.search="?id=2"');
  await page().waitForURL('**/item?id=2');
  expect(await act({ action: 'click', ref: old })).toContain('STALE');
  old = ref(await open('/frame'), 'Delete');
  await page().frame('f')!.goto(new URL('/file2', page().url()).href);
  expect(await act({ action: 'click', ref: old })).toContain('STALE');
  expect(await pressed()).toBe('nothing pressed');
  old = ref(await open('/boxes'), 'item 2 of 3');
  await page().evaluate('show("B2","B3","B4")');
  expect(await act({ action: 'click', ref: old })).toContain('STALE');
  expect(await pressed()).toBe('nothing pressed');
  old = ref(await open('/next'), 'Ship');
  await page().evaluate('show("B3")');
  expect(await act({ action: 'click', ref: old })).toContain('STALE');
  expect(await pressed()).toBe('nothing pressed');
  old = ref(await open('/twins'), 'item 2 of 3');
  await page().evaluate('show(2,3,4)');
  expect(await act({ action: 'click', ref: old })).toContain('STALE');
  expect(await pressed()).toBe('nothing pressed');
});

it('finds the chosen row again in a list the page built anew', async () => {
  const chosen = ref(await open('/board'), 'B2');
  await page().evaluate('show("B2","B3","B4")');
  await act({ action: 'click', ref: chosen });
  expect(await pressed()).toBe('pressed B2');
});

it('keeps the other controls while an advert reloads and the address moves', async () => {
  const view = await open('/advert');
  const again = async () => {
    await page().frame('ad')!.goto(new URL('/clock', page().url()).href);
    await page().evaluate('history.replaceState(0,"","?at="+Date.now())');
  };
  await again();
  await act({ action: 'click', ref: ref(view, 'Buy now') });
  expect(await pressed()).toBe('pressed main');
  const next = await act({ action: 'state' });
  await again();
  await act({ action: 'click', ref: ref(next, 'Delete') });
  expect(await pressed()).toBe('pressed file 1');
});

it('says how many controls a selector fits, and presses none of them', async () => {
  await open('/boxes');
  expect(await act({ action: 'click', selector: 'button' })).toContain('Selector matched 3 elements');
  expect(await pressed()).toBe('nothing pressed');
});
