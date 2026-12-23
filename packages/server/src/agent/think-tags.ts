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

/** Holds the stream back from an opening call tag until the whole answer has been read for calls. */
export function writtenCallHold(show?: (text: string) => void) {
  const OPEN = '<tool_call>';
  let seen = '';
  let shown = 0;
  const upTo = (end: number): void => {
    if (end > shown) { show?.(seen.slice(shown, end)); shown = end; }
  };
  return {
    push(chunk: string): void {
      seen += chunk;
      const tag = seen.indexOf(OPEN);
      const lt = seen.lastIndexOf('<');   // a piece may end inside the tag
      upTo(tag >= 0 ? tag : lt >= 0 && OPEN.startsWith(seen.slice(lt)) ? lt : seen.length);
    },
    /** `words` is the answer without the calls read from it; none means no call was read and the rest goes out whole. */
    end(words?: string): void {
      if (words === undefined) return upTo(seen.length);
      const said = seen.slice(0, shown).trim();
      if (words.startsWith(said) && words.length > said.length) show?.(words.slice(said.length));
    },
  };
}
