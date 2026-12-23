// The Dojo's theme: which palette of index.css the whole page wears. The server keeps the choice for every device
// and writes it into the page it serves, so the first paint is already right.

import * as api from './api';

/** In the card's order; the first is the start, and what an unknown value shows. */
export const THEMES = [
  { id: 'rice', name: 'Rice Paper' },
  { id: 'kiln', name: 'Kiln' },
  { id: 'porcelain', name: 'Porcelain' },
  { id: 'sumi', name: 'Sumi' },
  { id: 'matcha', name: 'Matcha' },
  { id: 'clay', name: 'Clay' },
  { id: 'shore', name: 'Shoreline' },
  { id: 'graphite', name: 'Graphite' },
  { id: 'aizome', name: 'Aizome' },
  { id: 'pine', name: 'Pine' },
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];

const page = document.documentElement;

export const currentTheme = (): ThemeId => THEMES.find((t) => t.id === page.dataset.theme)?.id ?? THEMES[0].id;

/** Dresses the page, and the browser's own bar with it. */
export function showTheme(id: string | null | undefined): void {
  if (id && id !== page.dataset.theme) page.dataset.theme = id;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(page).getPropertyValue('--bg-a').trim());
}

/** At start. The dev server's page names no theme, so there the server is asked. */
export async function startTheme(): Promise<void> {
  showTheme(page.dataset.theme);
  if (page.dataset.theme) return;
  const status = await api.getSetupStatus();
  if (status.ok) showTheme(status.data.theme);
}

/** Shows the theme at once and keeps it; a refused save puts the old one back and answers with the reason. */
export async function chooseTheme(id: ThemeId): Promise<string | null> {
  const before = currentTheme();
  showTheme(id);
  const saved = await api.setSetting('theme', id);
  if (saved.ok) return null;
  if (currentTheme() === id) showTheme(before);
  return saved.error;
}
