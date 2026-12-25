// The Dojo's theme: which palette of index.css the whole page wears. The server keeps the choice for every device
// and writes it into the page it serves, so the first paint is already right.

import { useEffect } from 'react';
import { THEME_PAINT_KEY, type ThemeChangedEvent, type WsEvent } from '@dojo/shared';
import { useWebSocket } from '../hooks/useWebSocket';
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

/** Dresses the page and the browser's own bar, and keeps a chosen theme's colors for the starting page. */
export function showTheme(id: string | null | undefined): void {
  if (id && id !== page.dataset.theme) page.dataset.theme = id;
  const look = getComputedStyle(page);
  const [ground, ink, scheme] = ['--bg-a', '--ink', 'color-scheme'].map((name) => look.getPropertyValue(name).trim());
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', ground);
  if (page.dataset.theme) localStorage.setItem(THEME_PAINT_KEY, `background:${ground};color:${ink};color-scheme:${scheme}`);
}

/** True when the Mac asks for less motion. */
export const prefersReducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

async function askTheme(): Promise<void> {
  const status = await api.getSetupStatus();
  if (status.ok) showTheme(status.data.theme);
}

/** At start. The dev server's page names no theme, so there the server is asked. */
export async function startTheme(): Promise<void> {
  showTheme(page.dataset.theme);
  if (!page.dataset.theme) await askTheme();
}

/** A theme chosen on another page shows here at once, or on reconnect if this page was cut off then. */
export function useFollowTheme(): void {
  const { subscribe, reconnectCount } = useWebSocket();
  useEffect(() => subscribe('theme:changed', (event: WsEvent) => showTheme((event as ThemeChangedEvent).theme)), [subscribe]);
  useEffect(() => { if (reconnectCount) void askTheme(); }, [reconnectCount]);
}

/** For what has to redraw when the page's theme changes. */
export function watchTheme(changed: () => void): () => void {
  const watch = new MutationObserver(changed);
  watch.observe(page, { attributeFilter: ['data-theme'] });
  return () => watch.disconnect();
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
