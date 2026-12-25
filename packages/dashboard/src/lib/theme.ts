// The Dojo's theme: which palette of index.css the whole page wears. The server keeps the choice for every device
// and writes it into the page it serves, so the first paint is already right.

import { useEffect } from 'react';
import { THEME_PAINT_KEY, type ThemeChangedEvent, type WsEvent } from '@dojo/shared';
import { useWebSocket } from '../hooks/useWebSocket';
import * as api from './api';

/** In the card's order; the first is the start, and what an unknown value shows. */
export const THEMES = [
  { id: 'midnight', name: 'Midnight' },
  { id: 'daylight', name: 'Daylight' },
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];

const page = document.documentElement;

const shade = (value?: string | null): ThemeId => THEMES.find(t => t.id === value)?.id ?? THEMES[0].id;
export const currentTheme = () => shade(page.dataset.theme);
let revision = 0;
/** The last shade the server is known to hold: where a refused save goes back to. */
let saved = currentTheme();

function paint(id: ThemeId, persist: boolean) {
  page.dataset.theme = id;
  const look = getComputedStyle(page);
  const [ground, ink, scheme] = ['--bg-a', '--ink', 'color-scheme'].map((name) => look.getPropertyValue(name).trim());
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', ground);
  if (persist) localStorage.setItem(THEME_PAINT_KEY, `background:${ground};color:${ink};color-scheme:${scheme}`);
}

/** New choices and broadcasts supersede outstanding reads and saves, even for the same shade. */
function show(value: string | null | undefined): void {
  const request = ++revision;
  const id = shade(value);
  if (!document.startViewTransition || !page.dataset.theme || id === currentTheme() || prefersReducedMotion()) {
    paint(id, !!value);
    return;
  }
  document.startViewTransition(() => { if (request === revision) paint(id, !!value); });
}

/** What the server says the shade is. */
export function showTheme(value: string | null | undefined): void {
  saved = shade(value);
  show(value);
}

/** True when the Mac asks for less motion. */
export const prefersReducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

async function askTheme(): Promise<void> {
  const request = ++revision;
  const status = await api.getSetupStatus();
  if (status.ok && request === revision) showTheme(status.data.theme);
}

/** At start. The dev server's page names no theme, so there the server is asked. */
export async function startTheme(): Promise<void> {
  if (page.dataset.theme) showTheme(page.dataset.theme);
  else await askTheme();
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

/** Shows the theme at once and keeps it; a refused save puts the saved one back and answers with the reason. */
export async function chooseTheme(id: ThemeId): Promise<string | null> {
  const next = shade(id);
  show(next);
  const request = revision;
  let reason: string;
  try {
    const answer = await api.setSetting('theme', next);
    if (answer.ok) { saved = next; return null; }
    reason = answer.error;
  } catch {
    reason = 'Could not save the theme. Check your connection.';
  }
  if (request !== revision) return null;
  show(saved);
  return reason;
}
