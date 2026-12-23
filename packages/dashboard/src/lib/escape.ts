// The one Escape of the dashboard. Whatever Escape can close stands in a stack in the order it opened, and one
// listener closes the innermost thing only: a card's question before its panel, a dialog before the panel behind it.

import { useEffect, useRef } from 'react';

const layers: Array<() => void> = [];

const onKey = (e: KeyboardEvent): void => {
  if (e.key === 'Escape') layers[layers.length - 1]?.();
};

/** While `open`, Escape calls `close`, unless something opened later is still open. The stage is `outermost`: it
 *  stands under everything, also under what mounted in the same moment (a child's effect runs before its parent's). */
export function useEscape(open: boolean, close: () => void, outermost = false): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const layer = (): void => latest.current();
    if ((outermost ? layers.unshift(layer) : layers.push(layer)) === 1) document.addEventListener('keydown', onKey);
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      if (layers.length === 0) document.removeEventListener('keydown', onKey);
    };
  }, [open, outermost]);
}
