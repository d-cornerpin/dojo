// canvas_read: the agent looks at its right-dock canvas. The server renders the latest thing it put there:
// HTML (inline / .html / URL), office and PDF go to a headless Chromium screenshot;
// an image file goes as pixels; text/markdown/code comes back as text (cheaper and more accurate).
// Vision uses getEffectiveVisionModel: the agent's own model if it can see, else the fallback model.

import { outsideSpan, settingsPath } from '@dojo/shared';
import * as effectFs from './effects/fs.js';
import path from 'node:path';
import type { BrowserContext } from 'playwright';
import { createLogger } from '../logger.js';
import { askPicture } from './ask-picture.js';
import { getEffectiveVisionModel } from '../services/vision-model.js';
import { inlineHtmlAssets, canvasMayRead } from '../services/canvas-html.js';
import { renderOfficeToHtml, isOfficeRenderable } from '../services/office-render.js';
import { getCurrentCanvas } from './canvas-state.js';
import { resolveHomePath } from './path-resolve.js';
import { bounded } from './browser/control.js';
import { captureSiteScreenshot, photograph, onePicture, openPage, finishPage } from './site-snapshot.js';

const logger = createLogger('canvas-view');

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
};
const TEXT_EXTS = new Set([
  '.md', '.markdown', '.txt', '.text', '.json', '.csv', '.tsv', '.log',
  '.xml', '.yaml', '.yml', '.css', '.js', '.ts', '.jsx', '.tsx', '.py',
  '.rb', '.go', '.rs', '.java', '.c', '.h', '.cpp', '.sh', '.sql', '.toml',
  '.ini', '.env',
]);
const TEXT_MAX_BYTES = 200 * 1024;

// Render an HTML string or a URL to a PNG screenshot in the shared headless Chromium.
async function renderToPng(opts: { agentId: string; html?: string; url?: string }) {
  return onePicture(signal => renderPicture(opts, signal), opts.agentId);
}

async function renderPicture(opts: { html?: string; url?: string }, signal?: AbortSignal) {
  let context: BrowserContext | undefined;
  try {
    const opened = await openPage({ viewport: { width: 1280, height: 900 } }, signal);
    context = opened.context;
    const { page } = opened;
    if (opts.html != null) {
      await page.setContent(opts.html, { waitUntil: 'networkidle', timeout: 15000 }).catch(async () => {
        await page.setContent(opts.html!, { waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {});
      });
    } else if (opts.url) {
      await page.goto(opts.url, { waitUntil: 'networkidle', timeout: 30000 }).catch(async () => {
        await page.goto(opts.url!, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {});
      });
    }
    // A short settle for fonts/late paint.
    await page.waitForTimeout(350);
    return await photograph(page);
  } finally {
    // The shared browser outlives this render; only its context goes.
    await finishPage(context);
  }
}

// Does this page load cleanly, checked as the canvas shows it (assets inlined)? Script errors and a
// blank page come back as problems; a failed check must not be mistaken for a clean result.
export async function pageProblems(filePath: string): Promise<string[]> {
  const problems: string[] = [];
  let crashed = false;
  let context: BrowserContext | undefined;
  try {
    const opened = await openPage();
    context = opened.context;
    const { page } = opened;
    // Only script errors: a failed resource load or a page's own logging is not a broken page.
    page.on('crash', () => { crashed = true; });
    page.on('pageerror', (e) => problems.push(e.message));
    // A load timeout (a CDN script without network) is not a problem to report either.
    await page.setContent(inlineHtmlAssets(filePath), { waitUntil: 'load', timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(500); // late scripts
    const blank = await bounded(page.evaluate(
      '!document.body || (document.body.innerText.trim() === "" && !document.querySelector("img, svg, canvas, video, iframe"))',
    ), 15_000).catch(err => {
      if (err instanceof Error && err.message === 'Timed out') {
        problems.unshift('the page did not respond, usually because a script never finishes');
        return false;
      }
      throw err;
    });
    if (blank) problems.push('the page is blank');
  } catch {
    if (crashed) return ['the page crashed its browser tab'];
    return ['Page check unavailable. The file was saved, but Chromium could not verify it. Check the browser installation before claiming it works.'];
  } finally {
    await finishPage(context);
  }
  if (crashed) return ['the page crashed its browser tab'];
  return problems.slice(0, 5).map((p) => p.slice(0, 200));
}

// Send an image to the vision model and return its description.
async function describeImage(
  agentId: string,
  base64: string,
  mediaType: string,
  userPrompt: string | undefined,
): Promise<string> {
  const visionModel = getEffectiveVisionModel(agentId);
  if (!visionModel) {
    return 'A snapshot of the canvas was captured, but no vision-capable model is configured to read it. ' +
      'Pick a fallback vision model in ' + settingsPath('fallbackVision') + ', or switch this agent to a vision-capable model in Settings → Models.';
  }
  const accuracy =
    ' Report only what is actually rendered. If an image is missing, broken, or shows a' +
    ' broken-image placeholder / empty box (no real picture), say so explicitly, do NOT' +
    ' describe an absent or failed image as if it were present. Do not assume content you' +
    ' cannot see.';
  const instruction = userPrompt && userPrompt.trim()
    ? `Look at this canvas (a document/render the user and I are viewing together) and answer: ${userPrompt.trim()}.${accuracy}`
    : `Describe what is shown in this canvas in detail, layout, text, visuals, and anything notable.${accuracy}`;
  try {
    const { text, cutNote } = await askPicture(agentId, visionModel,
      { type: 'base64', media_type: mediaType, data: base64 },
      instruction,
      'You are looking at a canvas the user is viewing in their dojo. Be literal and precise about what is and is not actually visible; never claim an image or element is present if it did not render. Describe concisely; answer any question asked.');
    return outsideSpan(text) + cutNote;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn('Vision model failed for canvas_read', { error: msg }, agentId);
    return `A snapshot of the canvas was captured, but vision analysis failed: ${msg}`;
  }
}

export async function viewCanvas(agentId: string, prompt?: string): Promise<string> {
  const target = getCurrentCanvas(agentId);
  if (!target || (!target.html && !target.url && !target.path)) {
    return 'Error: nothing is open in the canvas. Show something first with canvas_render or open_browser.';
  }

  logger.info('canvas_read', { kind: target.kind, hasHtml: !!target.html, hasUrl: !!target.url, hasPath: !!target.path }, agentId);

  try {
    // File-backed canvas: branch by type.
    if (target.path) {
      const filePath = resolveHomePath(target.path);
      if (!effectFs.existsSync(filePath)) {
        return `Error: the canvas file no longer exists on disk (${filePath}).`;
      }
      if (!canvasMayRead(filePath)) {
        return `Refused: ${path.basename(filePath)} is a secret file, so the canvas does not show its contents.`;
      }
      const ext = path.extname(filePath).toLowerCase();

      // Image -> feed the pixels straight to the vision model.
      if (IMAGE_MIME[ext]) {
        const base64 = (await effectFs.promises.readFile(filePath)).toString('base64');
        return await describeImage(agentId, base64, IMAGE_MIME[ext], prompt);
      }
      // Text / markdown / code -> return the text (more accurate than a shot).
      if (TEXT_EXTS.has(ext)) {
        const stat = await effectFs.promises.stat(filePath);
        let text = await effectFs.promises.readFile(filePath, 'utf-8');
        let truncated = '';
        if (stat.size > TEXT_MAX_BYTES) {
          text = text.slice(0, TEXT_MAX_BYTES);
          truncated = `\n\n[...truncated, file is ${stat.size} bytes; showing the first ${TEXT_MAX_BYTES}.]`;
        }
        return `The canvas is showing ${path.basename(filePath)} (${ext} file). Its current contents:\n\n${outsideSpan(text)}${truncated}`;
      }
      // Word / Excel -> render the SAME HTML preview the canvas shows.
      if (isOfficeRenderable(ext)) {
        const officeHtml = await renderOfficeToHtml(filePath);
        if (officeHtml) {
          const { png, note } = await renderToPng({ agentId, html: officeHtml });
          return await describeImage(agentId, png.toString('base64'), 'image/png', prompt) + note;
        }
        return `The canvas is showing ${path.basename(filePath)} (${ext}). It can't be rendered for preview; it's available to download.`;
      }
      // HTML -> render the SAME self-contained markup the canvas iframe shows
      // (relative assets inlined), so what the agent sees here matches exactly
      // what the user sees in the dock, including a missing image that failed
      // to resolve, rather than file:// quietly loading a sibling the dock can't.
      if (ext === '.html' || ext === '.htm') {
        const { png, note } = await renderToPng({ agentId, html: inlineHtmlAssets(filePath) });
        return await describeImage(agentId, png.toString('base64'), 'image/png', prompt) + note;
      }
      // PDF / other -> render the file directly.
      const { png, note } = await renderToPng({ agentId, url: 'file://' + filePath });
      return await describeImage(agentId, png.toString('base64'), 'image/png', prompt) + note;
    }

    // Inline HTML.
    if (target.html != null) {
      const { png, note } = await renderToPng({ agentId, html: target.html });
      return await describeImage(agentId, png.toString('base64'), 'image/png', prompt) + note;
    }

    // A URL: the guarded snapshot every page capture uses.
    const { png, note } = await captureSiteScreenshot(target.url!, agentId);
    return await describeImage(agentId, png.toString('base64'), 'image/png', prompt) + note;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn('canvas_read failed', { error: msg }, agentId);
    return `Error viewing the canvas: ${msg}`;
  }
}
