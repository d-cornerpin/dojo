import { useState } from 'react';

// Per-key collapsed state for a group of panels, persisted to localStorage.
// `defaultCollapsed` lives here because `toggle` must flip an untouched key
// away from the DEFAULT, which `!prev[k]` cannot do: ask only via `isCollapsed`.
export function usePanelCollapse(storageKey: string, defaultCollapsed = false) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem(storageKey) || '{}'); } catch { return {}; }
  });
  const isCollapsed = (k: string): boolean => collapsed[k] ?? defaultCollapsed;
  const toggle = (k: string) => setCollapsed(prev => {
    const next = { ...prev, [k]: !(prev[k] ?? defaultCollapsed) };
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* ignore */ }
    return next;
  });
  return { isCollapsed, toggle };
}
