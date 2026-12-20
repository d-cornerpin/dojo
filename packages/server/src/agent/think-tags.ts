export interface Split { text: string; thinking: string }

/** Separates reasoning inside a leading think tag from the answer, across arbitrary chunk boundaries. */
export function thinkTagSplitter() {
  const CLOSE = /<\/think(?:ing)?>/g;
  let phase: 'head' | 'think' | 'answer' | 'closed' = 'head';
  let held = '';
  let trim = false;
  let out = '';

  const answer = (s: string): string => {
    if (trim) { s = s.trimStart(); if (s) trim = false; }
    out += s;
    return s;
  };

  function decide() {
    const open = /^\s*<think(?:ing)?>/.exec(held);
    phase = open ? 'think' : 'answer';
    held = open ? held.slice(open[0].length) : held;
  }

  function push(chunk: string): Split {
    held += chunk;
    if (phase === 'head') {
      if (held.replace(/\s/g, '').length < 10) return { text: '', thinking: '' };
      decide();
    }
    if (phase !== 'think') { const text = answer(held); held = ''; return { text, thinking: '' }; }
    CLOSE.lastIndex = 0;
    const close = CLOSE.exec(held);
    if (close) {
      const thinking = held.slice(0, close.index);
      phase = 'closed'; trim = true;
      const text = answer(held.slice(close.index + close[0].length));
      held = '';
      return { text, thinking };
    }
    const lt = held.lastIndexOf('<');
    const keep = lt >= 0 && '</thinking>'.startsWith(held.slice(lt)) ? lt : held.length;
    const thinking = held.slice(0, keep);
    held = held.slice(keep);
    return { text: '', thinking };
  }

  function end(): Split & { answer: string } {
    if (phase === 'head') decide();
    const tail = held;
    held = '';
    if (phase === 'think') return { text: '', thinking: tail, answer: '' };
    const text = answer(tail);
    let thinking = '';
    let final = out;
    CLOSE.lastIndex = 0;
    const last = phase === 'closed' ? undefined : [...out.matchAll(CLOSE)].at(-1);
    if (last && !/<think(?:ing)?>/.test(out.slice(0, last.index))) { thinking = out.slice(0, last.index); final = out.slice(last.index + last[0].length).trimStart(); }
    return { text, thinking, answer: final };
  }

  return { push, end };
}
