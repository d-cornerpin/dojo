// ════════════════════════════════════════
// Headless Browser Session Manager
// Playwright-backed web_browse tool
// ════════════════════════════════════════

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { createLogger } from '../logger.js';
import { callModel } from './model.js';
import { getEffectiveVisionModel } from '../services/vision-model.js';
import { assertPublicHttpTarget } from './net-guard.js';
import { isPrimaryAgent } from '../config/platform.js';
import { outsideSpan, stripOutsideMarks } from '../tools/external-content.js';
import { redactText } from '../inspect/redact.js';

const logger = createLogger('browser');

export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// ── Per-Agent Session Map ──

const sessions = new Map<string, BrowserSession>();

// ── Idle close: a browser with no action for 10 minutes is closed (the next action opens a new one) ──

const IDLE_CLOSE_MS = 10 * 60_000;
const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();

function stopIdleClock(agentId: string): void {
  const t = idleTimers.get(agentId);
  if (t) clearTimeout(t);
  idleTimers.delete(agentId);
}

function startIdleClock(agentId: string): void {
  stopIdleClock(agentId);
  const t = setTimeout(() => {
    idleTimers.delete(agentId);
    closeSession(agentId).catch(() => {});
  }, IDLE_CLOSE_MS);
  if (typeof t.unref === 'function') t.unref();
  idleTimers.set(agentId, t);
}

// ── Rate Limiting ──

const actionTimestamps = new Map<string, number[]>();
const RATE_LIMIT = 30; // actions per minute
const RATE_WINDOW_MS = 60_000;

function checkRateLimit(agentId: string): boolean {
  const now = Date.now();
  let timestamps = actionTimestamps.get(agentId);
  if (!timestamps) {
    timestamps = [];
    actionTimestamps.set(agentId, timestamps);
  }

  // Prune old timestamps
  while (timestamps.length > 0 && timestamps[0] < now - RATE_WINDOW_MS) {
    timestamps.shift();
  }

  if (timestamps.length >= RATE_LIMIT) {
    return false;
  }

  timestamps.push(now);
  return true;
}

// Vision-model resolution lives in services/vision-model.ts: one helper governs every place
// the platform routes an image to a vision-capable model; which model sees is the user's choice.

// ── Browser Session ──

// The cookies and storage a context keeps, in memory only: what a handed-over page carries over.
type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

export class BrowserSession {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private visible = false;
  private launching: Promise<Page> | null = null;
  private agentId: string;

  constructor(agentId: string) {
    this.agentId = agentId;
  }

  private async ensurePage(): Promise<Page> {
    if (this.page && this.browser?.isConnected()) {
      return this.page;
    }
    if (this.launching) {
      // Single-flight: a launch already in progress is this caller's launch too, so two
      // overlapping web_browse calls never each start a Chromium.
      return this.launching;
    }

    this.launching = this.launchPage();
    try {
      return await this.launching;
    } finally {
      this.launching = null;
    }
  }

  private async launchPage(opts: { headless?: boolean; storageState?: StorageState } = {}): Promise<Page> {
    // Launch new browser
    const headless = opts.headless ?? true;
    logger.info('Launching browser', { headless }, this.agentId);
    const browser = await chromium.launch({
      headless,
      args: ['--disable-gpu', '--no-sandbox'],
    });

    // A stale disconnect must not blank a newer session: clear only if this is still the live browser.
    browser.on('disconnected', () => {
      logger.info('Browser disconnected', {}, this.agentId);
      if (this.browser === browser) {
        this.browser = null;
        this.page = null;
        this.visible = false;
      }
    });

    try {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        userAgent: BROWSER_UA,
        storageState: opts.storageState,
      });
      const page = await context.newPage();
      this.browser = browser;
      this.page = page;
      this.visible = !headless;
      return page;
    } catch (err) {
      // A context/page failure must not leave a Chromium that close() can never reach.
      await browser.close().catch(() => {});
      this.browser = null;
      this.page = null;
      throw err;
    }
  }

  async navigate(url: string): Promise<string> {
    // SSRF: refuse loopback/LAN/metadata BEFORE a browser is launched.
    // Playwright follows redirects and sub-resources itself: only the requested URL is checked.
    const address = isPrimaryAgent(this.agentId) ? null : (await assertPublicHttpTarget(url)).address;   // the main agent is exempt: it owns the Mac
    const page = await this.ensurePage();

    logger.info('Browser navigate', { url, address }, this.agentId);

    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    } catch (err) {
      // networkidle can time out on busy pages: retry with domcontentloaded
      if (String(err).includes('Timeout')) {
        logger.warn('networkidle timeout, retrying with domcontentloaded', { url }, this.agentId);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
      } else {
        throw err;
      }
    }

    const title = await page.title();
    const currentUrl = page.url();
    return `Navigated to ${outsideSpan(`"${title}"`)} (${currentUrl})`;   // a page title is page-author text
  }

  async screenshot(agentId: string): Promise<string> {
    if (!this.page) {
      return 'Error: No browser session. Use action "navigate" first.';
    }

    logger.info('Browser screenshot', {}, agentId);

    const buffer = await this.page.screenshot({ type: 'png', fullPage: false });
    const base64 = buffer.toString('base64');

    // Describe the page via the platform-wide vision helper: the agent's own model if it can see,
    // else the configured fallback; if neither exists the answer degrades with a pointer at Settings.
    const visionModel = getEffectiveVisionModel(agentId);
    if (!visionModel) {
      const currentUrl = this.page.url();
      const title = await this.page.title();
      return `Screenshot captured of ${outsideSpan(`"${title}"`)} (${currentUrl}). No vision-capable model is configured to describe the page. Pick a fallback vision model in Settings → Models → Fallback Vision Model, or switch the calling agent to a vision-capable model in Settings → Models.`;
    }

    try {
      const result = await callModel({
        agentId,
        modelId: visionModel.modelId,
        // An engine caption for the agent to read, not the user's turn.
        purpose: 'vision_caption',
        messages: [{
          role: 'user' as const,
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/png',
                data: base64,
              },
            },
            {
              type: 'text',
              text: 'Describe this web page screenshot. Identify interactive elements (buttons, links, text fields, menus) with their CSS selectors where possible, or describe their position. Be concise but thorough.',
            },
          ] as never,
        }],
        systemPrompt: 'You are a web page analyzer. Describe what you see precisely. Focus on interactive elements and their selectors.',
        tools: false,
      });

      return outsideSpan(result.content);   // a description of the page is the page's text
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn('Vision model failed for browser screenshot', { error: msg }, agentId);
      const currentUrl = this.page.url();
      const title = await this.page.title();
      return `Screenshot captured of ${outsideSpan(`"${title}"`)} (${currentUrl}). Vision analysis failed: ${msg}`;
    }
  }

  async click(selector: string): Promise<string> {
    if (!this.page) {
      return 'Error: No browser session. Use action "navigate" first.';
    }

    logger.info('Browser click', { selector }, this.agentId);

    try {
      await this.page.click(selector, { timeout: 5000 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return `Error clicking "${selector}": ${outsideSpan(msg)}`;   // Playwright quotes the page's HTML
    }

    // Wait for potential navigation/ajax
    try {
      await this.page.waitForLoadState('networkidle', { timeout: 10000 });
    } catch {
      // fine: the page might have long-polling
    }

    const currentUrl = this.page.url();
    return `Clicked "${selector}". Current page: ${currentUrl}`;
  }

  async type(selector: string, text: string): Promise<string> {
    if (!this.page) {
      return 'Error: No browser session. Use action "navigate" first.';
    }

    logger.info('Browser type', { selector, textLength: text.length }, this.agentId);

    try {
      await this.page.fill(selector, text);
      return `Typed ${text.length} characters into ${selector}`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return `Error typing into "${selector}": ${outsideSpan(msg)}`;   // Playwright quotes the page's HTML
    }
  }

  async scroll(direction: 'up' | 'down', amount: number): Promise<string> {
    if (!this.page) {
      return 'Error: No browser session. Use action "navigate" first.';
    }

    const delta = direction === 'down' ? amount : -amount;
    await this.page.mouse.wheel(0, delta);
    // Brief wait for lazy-loaded content
    await this.page.waitForTimeout(500);

    return `Scrolled ${direction} ${amount}px`;
  }

  /** The fenced page text, cut at 50,000 characters; `readNote` says so when the page was longer. */
  async extract(): Promise<{ page: string; readNote: string }> {
    if (!this.page) {
      return { page: 'Error: No browser session. Use action "navigate" first.', readNote: '' };
    }

    logger.info('Browser extract', {}, this.agentId);

    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const text = await this.page.evaluate('document.body.innerText') as string;
    const currentUrl = this.page.url();
    const title = await this.page.title();

    const maxChars = 50000;
    const truncated = text.length > maxChars;
    const content = truncated
      ? outsideSpan(text.substring(0, maxChars)) + `\n\n[Content truncated at ${maxChars} characters]`
      : outsideSpan(text);
    const readNote = truncated ? ` from the first ${maxChars} of ${text.length} characters; the rest was not read` : '';

    return { page: `Page: ${outsideSpan(`"${title}"`)} (${currentUrl})\n\n${content}`, readNote };
  }

  /** Reopen the live page as a visible window so the owner can finish a sign-in. */
  async handOver(): Promise<string> {
    if (!this.page) {
      return 'Error: No browser session. Use action "navigate" first.';
    }

    const url = this.page.url();
    const state = await this.page.context().storageState();   // memory only: a sign-in cookie never reaches disk
    await this.close();
    const page = await this.launchPage({ headless: false, storageState: state });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // A helper does not talk to the owner: its word goes through the main agent.
    const handOff = isPrimaryAgent(this.agentId) ? 'Ask the owner to finish the sign-in there and to tell you when he is done. If he is away from the Mac, open screen_broadcast so he can take control.' : 'Tell the main agent that the page is waiting for the owner\'s sign-in, and wait until it says he is done.';
    return `The page ${url} is now open as a window on this Mac, with what you did so far. ${handOff} Then carry on with web_browse; the window stays until you close it.`;
  }

  async close(): Promise<string> {
    if (this.browser) {
      logger.info('Closing browser session', {}, this.agentId);
      try {
        await this.browser.close();
      } catch {
        // Best-effort close
      }
      this.browser = null;
      this.page = null;
      this.visible = false;
    }
    return 'Browser session closed.';
  }

  isOpen(): boolean {
    return this.browser !== null && this.browser.isConnected();
  }
  isVisible(): boolean { return this.visible; }
}

// ── Public API ──

export function getOrCreateSession(agentId: string): BrowserSession {
  let session = sessions.get(agentId);
  if (!session) {
    session = new BrowserSession(agentId);
    sessions.set(agentId, session);
  }
  return session;
}

export async function closeSession(agentId: string): Promise<void> {
  stopIdleClock(agentId);
  const session = sessions.get(agentId);
  if (session) {
    await session.close();
    sessions.delete(agentId);
  }
}

// ── Tool Executor ──

export async function executeWebBrowse(
  agentId: string,
  args: {
    action: string;
    url?: string;
    selector?: string;
    text?: string;
    scroll_direction?: string;
    scroll_amount?: number;
    goal?: string;
  },
): Promise<string> {
  const { action, url, selector, text, scroll_direction, scroll_amount = 500, goal } = args;

  // Rate limit check, for every agent but the main one
  if (!isPrimaryAgent(agentId) && !checkRateLimit(agentId)) {
    return 'Error: Browser action rate limit exceeded (30 actions/minute). Wait before trying again.';
  }

  const session = getOrCreateSession(agentId);
  stopIdleClock(agentId);

  try {
    switch (action) {
      case 'navigate':
        if (!url) return 'Error: url is required for navigate action';
        return await session.navigate(url);

      case 'screenshot':
        return await session.screenshot(agentId);

      case 'click':
        if (!selector) return 'Error: selector is required for click action';
        return await session.click(selector);

      case 'type':
        if (!selector) return 'Error: selector is required for type action';
        if (!text) return 'Error: text is required for type action';
        return await session.type(selector, text);

      case 'scroll':
        return await session.scroll(
          (scroll_direction as 'up' | 'down') || 'down',
          scroll_amount,
        );

      case 'extract': {
        // `goal` is required for extract: without it, the raw page would dump into context.
        if (!goal || goal.trim().length === 0) {
          return (
            'Error: web_browse(action="extract") requires a `goal` parameter ' +
            'describing what to extract from the page. Example: ' +
            'web_browse({ action: "extract", goal: "the article headline and first paragraph" }). ' +
            'A required goal keeps the result small (~1-2K tokens) instead of dumping the raw page.'
          );
        }
        const { page: raw, readNote } = await session.extract();
        // The 45s bound is kept: a busy extractor stalls real turns for minutes, and the raw page
        // below is a genuine fallback; the note that rides the result keeps that fallback visible.
        let extractionSkipped: string | null = null;
        if (goal && goal.trim().length > 0) {
          try {
            const { selectModel } = await import('../router/selector.js');
            const { callModel } = await import('./model.js');
            const lightModel = selectModel('light', agentId);
            if (lightModel?.modelId) {
              const snippet = stripOutsideMarks(raw.length > 50_000 ? raw.slice(0, 50_000) : raw);
              const result = await callModel({
                agentId,
                modelId: lightModel.modelId,
                // An engine reading-aid for the agent to consume, not the user's turn.
                purpose: 'vision_caption',
                systemPrompt:
                  'You are a focused web page extractor. Return ONLY the information described by the goal, ' +
                  'in a compact, structured form. No preamble, no recap of the goal. If the page does not ' +
                  'contain the requested information, say so in one sentence.',
                messages: [
                  { role: 'user', content: redactText(`Goal: ${goal}\n\nPage content:\n${snippet}`, [agentId]) },
                ],
                tools: false,
                // Fail fast to the raw-page fallback below: a busy extractor model must not stall the turn.
                abortSignal: AbortSignal.timeout(45_000),
                bestEffort: true,
              });
              const extract = result.content?.trim();
              if (extract && extract.length > 0) {
                return `Extracted (goal: ${goal})${readNote}:\n\n${outsideSpan(extract)}`;
              }
              extractionSkipped = 'the extractor returned nothing, so the raw page is shown instead';
              logger.warn('web_browse extract: extractor returned empty content: falling back to raw', { agentId });
            } else {
              extractionSkipped = 'no light-tier model was available to apply it, so the raw page is shown instead';
            }
          } catch (err) {
            const why = err instanceof Error ? err.message : String(err);
            extractionSkipped = /abort|timed out|timeout/i.test(why)
              ? 'the extractor was still working at its 45s bound and was abandoned, so the raw page is shown instead'
              : 'the extractor failed, so the raw page is shown instead';
            logger.warn('web_browse extract: goal extraction failed: falling back to raw', {
              error: why,
            }, agentId);
          }
        }
        // The note rides the RESULT, so the agent learns its goal was not applied.
        return extractionSkipped
          ? `(NOTE: your extraction goal was NOT applied: ${extractionSkipped})\n\n${raw}`
          : raw;
      }

      case 'hand_over':
        return await session.handOver();

      case 'close':
        await closeSession(agentId);
        return 'Browser session closed.';

      default:
        return `Error: Unknown action "${action}". Valid actions: navigate, screenshot, click, type, scroll, extract, hand_over, close`;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('web_browse action failed', { action, error: msg }, agentId);
    return `Error: Browser action "${action}" failed: ${msg}`;
  } finally {
    // The idle clock restarts after every action except close and while the owner's window is open.
    if (action !== 'close' && !session.isVisible()) startIdleClock(agentId);
  }
}
