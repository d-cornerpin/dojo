export interface Split { text: string; thinking: string }

const CLOSERS = ['</think>', '</thinking>'];

/** Separates reasoning inside a leading think tag from the answer, across arbitrary chunk boundaries. */
export function thinkTagSplitter() {
  const CLOSE = /<\/think(?:ing)?>/g;
  let phase: 'head' | 'think' | 'answer' = 'head';
  let held = '';
  let opened = false;
  let trim = false;
  let out = '';

  const answer = (s: string): string => {
    if (trim) { s = s.trimStart(); if (s) trim = false; }
    out += s;
    return s;
  };

  function push(chunk: string): Split {
    held += chunk;
    if (phase === 'head') {
      if (held.replace(/\s/g, '').length < 10) return { text: '', thinking: '' };
      const open = /^\s*<think(?:ing)?>/.exec(held);
      phase = open ? 'think' : 'answer';
      opened = !!open;
      held = open ? held.slice(open[0].length) : held;
    }
    if (phase === 'answer') { const text = answer(held); held = ''; return { text, thinking: '' }; }
    CLOSE.lastIndex = 0;
    const close = CLOSE.exec(held);
    if (close) {
      const thinking = held.slice(0, close.index);
      phase = 'answer'; trim = true;
      const text = answer(held.slice(close.index + close[0].length));
      held = '';
      return { text, thinking };
    }
    const lt = held.lastIndexOf('<');
    const keep = lt >= 0 && CLOSERS.some((c) => c.startsWith(held.slice(lt))) ? lt : held.length;
    const thinking = held.slice(0, keep);
    held = held.slice(keep);
    return { text: '', thinking };
  }

  function end(): Split & { answer: string } {
    const tail = held;
    held = '';
    if (phase === 'think') return { text: '', thinking: tail, answer: '' };
    const text = phase === 'head' ? answer(tail) : '';
    let thinking = '';
    let final = out;
    const closes = opened ? [] : [...out.matchAll(CLOSE)];
    const last = closes[closes.length - 1];
    if (last) { thinking = out.slice(0, last.index); final = out.slice(last.index + last[0].length).trimStart(); }
    return { text, thinking, answer: final };
  }

  return { push, end };
}
