import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Row, useFold } from './Row';

const GAP = 14;

/** What a card is dealt by: a card that folds counts as closed, so it stands in the same place open or closed. */
const dealtHeight = (card: HTMLElement): number => {
  const part = (name: string): number => card.querySelector<HTMLElement>(name)?.offsetHeight ?? 0;
  return card.offsetHeight + (card.matches('.fold.card--open') ? part('.fold__closed') - part('.fold__body') : 0);
};

/** The cards of a page: the first at the top left, the next to its right, each later one under the shortest column. A
 *  card keeps its column while it opens or grows; another number of columns or another list of cards deals them anew.
 *  Lists of cards that stand under each other share their columns when `most` is the length of the longest. */
export const Cards = ({ small, most, className = '', children }: {
  small?: boolean; most?: number; className?: string; children: ReactNode;
}) => {
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = grid.current!;
    const dealt = new Map<Element, number>();
    let columns = 0;
    let filling = true;   // until the first load is over, the heights say nothing yet
    const lay = () => {
      const cards = [...el.children] as HTMLElement[];
      const longest = most ?? cards.length;
      const fit = Math.max(1, Math.floor((el.clientWidth + GAP) / ((small ? 238 : 310) + GAP)));
      const wanted = longest > 1 ? Math.min(fit, longest) : fit;
      const same = wanted === columns && cards.length === dealt.size && [...dealt.keys()].every((card, i) => card === cards[i]);
      if (filling || !same) dealt.clear();
      columns = wanted;
      filling &&= el.querySelector('[data-loading]') !== null;
      el.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
      const ends = Array<number>(columns).fill(0);
      for (const card of cards) {
        // Columns a few pixels apart count as level, so the left one fills first.
        const column = dealt.get(card) ?? ends.findIndex((end) => end - Math.min(...ends) <= 8);
        dealt.set(card, column);
        ends[column] += dealtHeight(card) + GAP;
        card.style.gridArea = `auto / ${column + 1} / span ${card.offsetHeight + GAP}`;
        sizes.observe(card);
      }
    };
    const sizes = new ResizeObserver(lay);
    const list = new MutationObserver(lay);
    sizes.observe(el);
    list.observe(el, { childList: true, subtree: true });
    lay();
    return () => { sizes.disconnect(); list.disconnect(); };
  }, [small, most]);
  return <div ref={grid} className={`cards ${small ? '' : 'max-w-4xl'} ${className}`}>{children}</div>;
};

/** A card that folds: its name, state and main switch stand on its head (`control`), the rest opens under it and stays
 *  as it was left. `needs` is what waits for the person: it opens the card and shows on it even closed. `closed` shows
 *  only while it is closed, with a word for unsaved text (a form says it with `data-unsaved`) or an error in the card. */
export const FoldCard = ({ name, control, needs, closed, initiallyOpen, children }: {
  name: string; control?: ReactNode; needs?: ReactNode; closed?: ReactNode; initiallyOpen?: boolean; children: ReactNode;
}) => {
  const { fold } = useFold(!!needs || initiallyOpen);
  return (
    <div className={`card fold ${fold.open ? 'card--open' : ''}`}>
      <Row title name={name} {...fold} control={control} />
      <div className="fold__part">{needs}</div>
      {/* Out of sight it keeps its height: that is how tall the card will be closed. */}
      <div className="fold__part fold__closed" style={fold.open ? { position: 'absolute', visibility: 'hidden' } : undefined}>
        <span className="badge badge--warn fold__unsaved">Unsaved</span>
        <span className="badge badge--error fold__failed">Error</span>
        {closed}
      </div>
      <div className="fold__part fold__body" hidden={!fold.open}>{children}</div>
    </div>
  );
};

/** Opens the closed card that `el` stands in, for whatever leads a person there. */
export const openCard = (el: Element): void => {
  const head = el.closest('.fold')?.querySelector<HTMLElement>('[aria-expanded]');
  if (head?.getAttribute('aria-expanded') === 'false') head.click();
};
