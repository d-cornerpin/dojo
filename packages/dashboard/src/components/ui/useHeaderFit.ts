import { useLayoutEffect, useRef } from 'react';
import { usePhone } from '../../hooks/useViewport';

const gap = 14;

// The sections stand in the middle of the header and take what both sides leave: recents give way,
// the one longest unvisited first, and where Chat and Activity do not fit either, the row is folded into the menu.
function fit(row: HTMLElement, phone: boolean) {
  const head = row.parentElement;
  if (!head) return;
  const items = Array.from(row.children) as HTMLElement[];
  for (const item of items) item.hidden = false;
  const box = head.getBoundingClientRect();
  let fold = phone;
  if (!fold && box.width) {
    const name = head.parentElement?.querySelector(':scope[data-compact="true"] > .room-agent');
    const before = [...Array.from(head.children).slice(0, Array.from(head.children).indexOf(row)), ...(name ? [name] : [])];
    const after = Array.from(head.children).slice(Array.from(head.children).indexOf(row) + 1);
    const middle = box.left + box.width / 2;
    const from = Math.max(...before.map(el => el.getBoundingClientRect().right));
    const to = Math.min(...after.map(el => el.getBoundingClientRect().left));
    const space = 2 * (Math.min(middle - from, to - middle) - gap);
    const recents = items.filter(item => item.dataset.seen).sort((a, b) => Number(a.dataset.seen) - Number(b.dataset.seen));
    for (const item of recents) if (row.scrollWidth > space) item.hidden = true;
    fold = row.scrollWidth > space;
  }
  head.toggleAttribute('data-fold', fold);
}

export function useHeaderFit() {
  const ref = useRef<HTMLElement>(null);
  const phone = usePhone();
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const measure = () => fit(row, phone);
    measure();
    void document.fonts?.ready.then(measure);
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    const head = row.parentElement;
    // The header changes when the canvas button comes; the agent's name when another agent is shown.
    for (const el of [head, head?.parentElement?.querySelector(':scope > .room-agent'), row]) if (el) watch.observe(el);
    return () => watch.disconnect();
  });
  return ref;
}
