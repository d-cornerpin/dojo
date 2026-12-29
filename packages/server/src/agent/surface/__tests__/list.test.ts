import { expect, it } from 'vitest';
import { Surface } from '../list.js';
it('pages once, spends its ids and detects changed neighbours and disabled rows', async () => {
  const row = { role:'button', name:'Pay', key:'0', ref:'pay', text:'button Pay', disabled:false, urgent:false, near:'rent' };
  const list = new class extends Surface {
    async capture() { return [row,...Array(50).fill({...row, text:'x'.repeat(60)})]; }
    async header() { return 'Ledger'; }
    take = (id:string) => this.resolve(id);
    validate = (r:typeof row) => this.check(row,r,[r],false);
  }();
  const view = await list.read();
  const ref = view.match(/\[(r\d+)\]/)![1], cursor = view.match(/cursor (p\d+)/)![1];
  expect((await list.take(ref)).expected).toBe(row);
  expect(() => list.validate({...row,near:'bill'})).toThrow(/CHANGED/);
  expect(() => list.validate({...row,disabled:true})).toThrow(/BLOCKED/);
  await list.read('',cursor);
  await expect(list.take(ref)).rejects.toThrow(/STALE/);
  await expect(list.read('',cursor)).rejects.toThrow(/STALE/);
  const again = (await list.read()).match(/\[(r\d+)\]/)![1];
  list.spend();
  await expect(list.take(again)).rejects.toThrow(/STALE/);
});
