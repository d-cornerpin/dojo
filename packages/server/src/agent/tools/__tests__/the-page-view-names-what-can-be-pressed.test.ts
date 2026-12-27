import { expect, it } from 'vitest';
import { browserPages } from './browser-pages.js';

const lines = Array.from({ length: 200 }, (_, i) => '<p style="margin:40px 0">Paragraph ' + i + '</p>').join('');
const countries = Array.from({ length: 200 }, (_, i) => '<option>Country ' + i + '</option>').join('') + '<option>United States of America</option>';
const { act, open, page, ref } = await browserPages({
  '/words': '<a href="/x"><h3>Storm closes the bridge</h3></a><button>Pay <strong>49.00</strong></button><a href="/y"><img alt="Archive"></a>' +
    '<details><summary>How long does it take?</summary><p>Two days</p></details><div aria-label="Summary">Total 40</div>' +
    '<ul><li>Note <input value="typed-by-owner"><button>Save</button></li></ul>' +
    '<label><input type="checkbox" style="pointer-events:none"> Accept terms</label>',
  '/long': '<p id="c">0</p><script>setInterval(()=>{c.textContent=Date.now()},50)</script>' + lines,
  '/cards': '<div id="f"></div><script>for(let n=0;n<60;n++)f.innerHTML+="<div style=height:150px><div>Lamp "+n+"</div><div>"+(n+500)+".00</div><button>Save</button></div>"</script>',
  '/shop': '<div id="f"></div><script>for(let n=0;n<60;n++)f.innerHTML+="<div style=height:150px><a href=/x>Lamp "+n+"</a><div>"+(n+500)+".00</div><button>Save</button></div>"</script>',
  '/repeats': '<div id="f"></div><script>for(let n=0;n<60;n++)f.innerHTML+="<div style=height:150px><a href=/x>Lamp "+n+"</a><div>"+(n%3+20)+".00</div><div>In stock</div><button>Save</button></div>"</script>',
  '/select': '<label>Country<select>' + countries + '</select></label>',
  '/late': '<input type="time" aria-label="Start"><button disabled>Send</button>',
});

it('shows the words inside links, buttons, pictures and fold-open lines', async () => {
  const view = await open('/words');
  for (const words of ['Storm closes the bridge', 'Pay 49.00', 'Archive', 'How long does it take?']) expect(ref(view, words)).toBeTruthy();
  expect(view).toContain('Total 40');
  expect(view).toContain('checkbox "Accept terms" no ref, click its label with selector');
  expect(view).not.toContain('typed-by-owner');
  expect(await act({ action: 'click', ref: ref(view, 'How long') })).toContain('Two days');
});

it('reads on beside a running clock', async () => {
  const first = await open('/long');
  await page().waitForTimeout(300);
  const next = await act({ action: 'state', cursor: first.match(/cursor (p\d+)/)![1] });
  expect(next).toContain('Paragraph 120');
});

it('shows the part of the page that was scrolled to', async () => {
  await open('/long');
  for (let i = 0; i < 4; i++) {
    const view = await act({ action: 'scroll', scroll_amount: 1500 + i * 13 });
    expect(Number(view.match(/Paragraph (\d+)/)![1])).toBeGreaterThan(10);
  }
});

it.each(['/cards', '/shop'])('starts a scrolled view with a whole card, never with a price that has lost its name: %s', async (path) => {
  await open(path);
  for (let i = 0; i < 4; i++) {
    const view = await act({ action: 'scroll', scroll_amount: 1450 + i * 37 });
    const [, name, price] = view.match(/· Page\n(?:.*link ")?Lamp (\d+)"?\n(\d+)\.00\n/) ?? [, view];
    expect(Number(name)).toBeGreaterThan(5);
    expect(Number(price)).toBe(Number(name) + 500);
  }
});

it('starts with the card in sight when its price stands on other cards too', async () => {
  await open('/repeats');
  for (let i = 0; i < 7; i++) {
    const view = await act({ action: 'scroll', scroll_amount: 900 + i * 37 });
    const [, name] = view.match(/· Page\n.*link "Lamp (\d+)"\n2\d\.00\nIn stock\n/) ?? [, view];
    const top = await page().evaluate(() => scrollY / 150);
    expect(Number(name)).toBeGreaterThanOrEqual(Math.floor(top));
    expect(Number(name)).toBeLessThanOrEqual(Math.ceil(top) + 1);
  }
});

it('names the choices of a long list that hold the words asked for, and says what a field or button wants', async () => {
  const country = ref(await open('/select'), 'Country');
  expect(await act({ action: 'select', ref: country, option: 'United States' })).toMatch(/Options: \n.*\nUnited States of America\n/);
  expect(await act({ action: 'select', ref: country, option: 'Nowhere' })).toMatch(/Country 0 \| Country 1 .*cut, use extract/s);
  await act({ action: 'select', ref: country, option: 'Country 7' });
  expect(await page().locator('select').inputValue()).toBe('Country 7');
  const view = await open('/late');
  expect(await act({ action: 'click', ref: ref(view, 'Send') })).toContain('press Tab in the last field');
  expect(await act({ action: 'type', ref: ref(view, 'Start'), text: 'half past two' })).toContain('HH:MM for a time');
  await act({ action: 'type', ref: ref(await act({ action: 'state' }), 'Start'), text: '14:30' });
  expect(await page().getByLabel('Start').inputValue()).toBe('14:30');
});
