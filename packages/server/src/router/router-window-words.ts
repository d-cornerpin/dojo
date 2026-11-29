// Owner-facing words for an auto agent that cannot run at the router window (router-window.ts). They name
// the router's smallest model and the slider; "pick a bigger model" would push the owner to pin a pricier one.

import { autoRouterContext, isAutoRouted, routerWindowFloor } from './router-window.js';
import { honestStopWords } from '../agent/v2/error-format.js';
import { NO_BIG_ROUTER_MODEL, nameOf, noFitWords } from '../healer/owner-notices.js';
import { getDb } from '../db/connection.js';
import { bindingDeclaredSpeed } from '../agent/model.js';

export interface AutoRouterContext { modelName: string; floorTokens: number; windowTokens: number }

const k = (tokens: number): string => `${Math.round(tokens / 1000)}k`;
const SLIDER = '"Context window for automatic choice"';

function theFix(r: AutoRouterContext): string {
  return r.windowTokens < r.floorTokens
    ? `raise the ${SLIDER} slider on the Router tab in Settings (it can go up to ${k(r.floorTokens)}, the window of the router's smallest model, ${r.modelName})`
    : `the ${SLIDER} slider on the Router tab is already at its top, set by the router's smallest model, ${r.modelName} (${k(r.floorTokens)}): raise that model's window or take it off the router`;
}

/** The WINDOW_TOO_SMALL card for an auto agent (`memory/window-starvation-card.ts`). */
export function autoStarvedCardText(r: AutoRouterContext): string {
  return `This agent cannot hold a conversation: it runs on automatic model choice, every model the router picks runs at one ${k(r.windowTokens)} window, `
    + 'and its instructions and tools need more than that. Nothing has been lost, and nothing here needs deleting. '
    + `To fix it, ${theFix(r)}; or give this agent a shorter tool list. It will not start working on its own until one of those changes.`;
}

/** The no-fit notice the owner reads for an auto agent (`agent/v2/honest-stop.ts`). */
export function autoNoFitOwnerWords(r: AutoRouterContext): string {
  return `This agent's turn was not run: on automatic model choice it runs at the router's one ${k(r.windowTokens)} window, which cannot hold its instructions and tools. `
    + `Your message is kept. To fix it, ${theFix(r)}, and it will answer.`;
}

/** A pinned agent whose provider's DECLARED speed, not its window, cannot load its instructions: the cause and the fix. */
export function declaredSpeedWords(agentId: string): string | null {
  let speed: number | null = null;
  try {
    const modelId = (getDb().prepare('SELECT model_id FROM agents WHERE id = ?').get(agentId) as { model_id: string | null } | undefined)?.model_id;
    speed = modelId && !isAutoRouted(agentId) ? bindingDeclaredSpeed(modelId) : null;
  } catch { /* unreadable: the window words stand */ }
  return speed === null ? null : `the reading speed declared for its provider (${speed} tokens per second) leaves too little room: the engine plans each turn to load in half the time the provider's patience allows, and at that speed its instructions and tools alone do not fit. `
    + 'In Settings, Providers, raise or clear that reading speed, or raise the patience, and it will answer your message.';
}

export function noFitOwnerWords(agentId: string): string {
  const speed = declaredSpeedWords(agentId);
  if (speed) return `This agent's turn was not run and your message is kept: ${speed}`;
  const r = autoRouterContext(agentId);
  if (r) return autoNoFitOwnerWords(r);
  return isAutoRouted(agentId) ? `This agent's turn was not run and your message is kept: ${NO_BIG_ROUTER_MODEL}.` : honestStopWords('no_model_fits');
}

/** The owner's no-fit card and text: an auto agent's names the router's smallest model and the slider. */
export function noFitCardWords(agentId: string): string {
  const name = nameOf(agentId);
  const speed = declaredSpeedWords(agentId);
  if (speed) return `${name} can't run: ${speed}`;
  if (!isAutoRouted(agentId)) return noFitWords(name);
  const model = routerWindowFloor()?.modelName;
  if (!model) return `${name} can't run on automatic model choice: ${NO_BIG_ROUTER_MODEL} your message.`;
  return `${name} can't run on automatic model choice: the router's smallest model, ${model}, sets a window too small for its instructions and tools. `
    + `On the Router tab in Settings, raise the ${SLIDER} slider, or raise ${model}'s window or take it off the router, or give it fewer tools, and it will answer your message.`;
}
