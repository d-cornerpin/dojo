/** Everything on the page whose tooltip says this. */
export const allByTip = (says: string | RegExp): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[data-tip]')].filter((el) => (typeof says === 'string' ? el.dataset.tip === says : says.test(el.dataset.tip!)));
export const byTip = (says: string | RegExp): HTMLElement => {
  const found = allByTip(says);
  if (found.length !== 1) throw new Error(`${found.length} elements with the tip ${says}`);
  return found[0];
};
