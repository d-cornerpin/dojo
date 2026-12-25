/** The textarea has zero border and padding. Its parent owns the inset. */
export function fitPrompt(field: HTMLTextAreaElement, compact: boolean) {
  const line = parseFloat(window.getComputedStyle(field).lineHeight) || 24;
  const floor = Math.round(line * (compact ? 1 : 2));
  const cap = Math.round(line * (compact ? 2 : 8));
  const previous = field.scrollTop;
  field.style.height = '0px';
  const content = field.scrollHeight;
  field.style.height = Math.max(floor, Math.min(content, cap)) + 'px';
  field.style.overflowY = content > cap ? 'auto' : 'hidden';
  if (content > cap) field.scrollTop = previous;
}

// Only a width change calls for another measurement. Observing height too
// makes the observer react to the height it just set.
export function watchPrompt(field: HTMLTextAreaElement, fit: () => void) {
  let width = field.clientWidth;
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    if (field.clientWidth === width) return;
    width = field.clientWidth;
    fit();
  });
  observer?.observe(field);
  window.visualViewport?.addEventListener('resize', fit);
  document.fonts?.addEventListener('loadingdone', fit);
  return () => {
    observer?.disconnect();
    window.visualViewport?.removeEventListener('resize', fit);
    document.fonts?.removeEventListener('loadingdone', fit);
  };
}
