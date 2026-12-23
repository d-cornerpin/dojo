import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from './ui';
import type { WsEvent } from '@dojo/shared';
import * as api from '../lib/api';
import { copyTextToClipboard } from '../lib/clipboard';
import { useWebSocket } from '../hooks/useWebSocket';
import { useRightDock, type DockSpec } from './RightDockProvider';
import { useActiveAgent } from './ActiveAgentProvider';
import { CanvasMarkdown } from './CanvasMarkdown';
import { CanvasCode } from './CanvasCode';

/*
 * The canvas: a content-aware view in the right dock. It renders three ways:
 *   - inline HTML (dock.html)        -> sandboxed iframe (srcDoc)
 *   - a file on disk (dock.url is a /api/upload/download/<id> URL, or dock.path)
 *        -> fetched + rendered by type: HTML iframe, Markdown formatted,
 *           text/code monospaced, images/PDF inline. Gets a download button.
 *   - an external URL                -> plain iframe
 *
 * File-backed canvases auto-refresh: when the agent edits the backing file
 * (file_write / file_patch / file_append) the server emits `canvas:updated`
 * with the path, and we re-fetch: no manual refresh, no re-issued tool call.
 */

interface DescribeData {
  fileId: string;
  filename: string;
  mime: string;
  ext: string;
  size: number;
  path: string;
  text?: string;
  inlineUrl: string;
  downloadUrl: string;
  /** For Word/Excel: a /render URL that serves an HTML preview. null otherwise. */
  renderUrl?: string | null;
}


/*
 * SECURITY: canvas HTML is model-authored, so it renders in an OPAQUE origin,
 * never ours: srcDoc + CANVAS_SANDBOX, and no allow-same-origin (it cancels
 * the sandbox next to allow-scripts). A blob: URL is fetched against its
 * creator's origin, which an opaque-origin frame may not use, so the file
 * path FETCHES its HTML instead of navigating; the server serves that body as
 * octet-stream so the URL is inert in an address bar too.
 */
const CANVAS_SANDBOX = 'allow-scripts allow-popups allow-forms';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico']);
const MARKDOWN_EXTS = new Set(['.md', '.markdown']);
const HTML_EXTS = new Set(['.html', '.htm']);
// Plain text shown as-is (no highlighting); everything else text-like is treated
// as code and syntax-highlighted.
const PLAIN_TEXT_EXTS = new Set(['.txt', '.text', '.log', '']);

/** Pull the fileId out of one of our own download URLs, else null. */
function fileIdFromUrl(url?: string): string | null {
  if (!url) return null;
  const m = url.match(/\/api\/upload\/download\/([^/?#]+)/);
  return m ? m[1] : null;
}

export function CanvasView({ dock }: { dock: Extract<DockSpec, { kind: 'canvas' }> }) {
  const { close } = useRightDock();
  const { subscribe } = useWebSocket();
  const { agentId: viewedAgentId } = useActiveAgent();
  const [nonce, setNonce] = useState(0);

  const htmlInline = dock.html != null;
  const fileId = useMemo(() => fileIdFromUrl(dock.url), [dock.url]);
  const fileBacked = !htmlInline && !!fileId;
  const externalUrl = !htmlInline && !fileBacked && !!dock.url;

  const [meta, setMeta] = useState<DescribeData | null>(null);
  const [loading, setLoading] = useState(fileBacked);
  const [error, setError] = useState<string | null>(null);
  // For HTML canvases: toggle between the rendered page and its source.
  const [htmlView, setHtmlView] = useState<'rendered' | 'code'>('rendered');
  useEffect(() => { setHtmlView('rendered'); }, [dock.html, dock.url, dock.path]);

  // Fetch file metadata + (for text) content. Re-runs on refresh / auto-refresh.
  useEffect(() => {
    if (!fileBacked || !fileId) { setMeta(null); return; }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api.request<DescribeData>(`/upload/describe/${fileId}`).then((res) => {
      if (cancelled) return;
      if (res.ok) setMeta(res.data);
      else setError(res.error || 'Could not load this file');
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [fileBacked, fileId, nonce]);

  // Auto-refresh when the backing file is edited on disk. Canvas is per-agent, so
  // only react to updates for the agent currently being viewed (the same agent
  // whose canvas this dock is showing), never to a background agent's edit.
  const watchedPath = dock.path ?? meta?.path ?? null;
  useEffect(() => {
    if (!fileBacked || !watchedPath) return;
    const unsub = subscribe('canvas:updated', (e: WsEvent) => {
      if (e.type !== 'canvas:updated') return;
      if (e.agentId !== viewedAgentId) return;
      if (e.data.path === watchedPath) setNonce((n) => n + 1);
    });
    return unsub;
  }, [fileBacked, watchedPath, subscribe, viewedAgentId]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  const title = dock.title ?? meta?.filename ?? 'Canvas';
  const canDownload = fileBacked && !!meta;

  // Type flags (meta-dependent ones are false until metadata loads).
  const ext = meta?.ext ?? '';
  const isImage = !!meta && (meta.mime.startsWith('image/') || IMAGE_EXTS.has(ext));
  const isPdf = !!meta && (meta.mime === 'application/pdf' || ext === '.pdf');
  const isHtmlFile = !!meta && (HTML_EXTS.has(ext) || meta.mime === 'text/html');
  // An HTML canvas (inline markup OR an .html file) gets the Rendered / Code tab.
  const isHtmlCanvas = htmlInline || (fileBacked && isHtmlFile);
  const htmlSource = htmlInline ? dock.html ?? '' : isHtmlFile ? meta?.text ?? '' : '';

  // ── Rendered markup for a file-backed HTML canvas ──
  // Fetched, never navigated to: the body comes back with the sibling assets
  // inlined as data URIs, and we hand it to a srcDoc iframe under
  // CANVAS_SANDBOX (see the note above). `htmlSource` above stays the RAW file
  // for the Code tab: the data-URI-expanded version is for rendering only.
  const inlineUrl = isHtmlFile ? meta?.inlineUrl ?? null : null;
  const [renderedHtml, setRenderedHtml] = useState<string | null>(null);
  const [renderErr, setRenderErr] = useState<string | null>(null);
  useEffect(() => {
    if (!inlineUrl) { setRenderedHtml(null); setRenderErr(null); return; }
    let cancelled = false;
    setRenderedHtml(null);
    setRenderErr(null);
    (async () => {
      try {
        // `fetchUrl`: a URL the server handed us on the canvas meta, not an
        // `/api` path we built, but still through the one door.
        const sent = await api.fetchUrl(inlineUrl, { credentials: 'include' });
        if (!sent.ok) throw new Error(sent.error);
        const res = sent.response;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const html = await res.text();
        if (!cancelled) setRenderedHtml(html);
      } catch (err) {
        if (!cancelled) setRenderErr(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => { cancelled = true; };
  }, [inlineUrl, nonce]);

  // ── Copy contents to clipboard ──
  // What gets copied depends on the type: the HTML source for an HTML canvas,
  // the raw text for code/markdown/json/csv, and the document's text for
  // Word/Excel (parsed from the render HTML). Images/PDF/external pages have
  // no useful text, so the button is hidden for them.
  const [copied, setCopied] = useState(false);
  const canCopy =
    (isHtmlCanvas && !!htmlSource) ||
    (!!meta && typeof meta.text === 'string' && meta.text.length > 0) ||
    !!meta?.renderUrl;
  const handleCopy = useCallback(async () => {
    let text = '';
    if (isHtmlCanvas && htmlSource) {
      text = htmlSource;
    } else if (meta && typeof meta.text === 'string' && meta.text) {
      text = meta.text;
      if (ext === '.json') { try { text = JSON.stringify(JSON.parse(meta.text), null, 2); } catch { /* keep raw */ } }
    } else if (meta?.renderUrl) {
      // Word/Excel: the rendered frame is sandboxed to an opaque origin, so fetch its HTML and parse it.
      const sent = await api.fetchUrl(meta.renderUrl, { authorize: true });
      if (sent.ok) {
        try {
          const html = await sent.response.text();
          const parsed = new DOMParser().parseFromString(html, 'text/html');
          text = (parsed.body?.innerText || parsed.body?.textContent || '').trim();
        } catch { /* leave empty */ }
      }
    }
    if (!text) return;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }, [isHtmlCanvas, htmlSource, meta, ext]);

  // ── Body ──
  let body: React.ReactNode = null;
  if (externalUrl) {
    body = <iframe key={nonce} src={dock.url} title={title} className="dojo3-dock__frame" />;
  } else if (isHtmlCanvas && (htmlInline || meta)) {
    if (htmlView === 'code') {
      body = htmlSource ? (
        <div className="dojo3-canvas__doc">
          <CanvasCode content={htmlSource} ext=".html" />
        </div>
      ) : (
        <div className="dojo3-canvas__state">This page is too large to show its code.</div>
      );
    } else if (htmlInline) {
      body = (
        <iframe
          key={nonce}
          srcDoc={dock.html}
          title={title}
          className="dojo3-dock__frame"
          sandbox={CANVAS_SANDBOX}
        />
      );
    } else if (renderErr) {
      body = <div className="dojo3-canvas__state dojo3-canvas__state--err">Could not load this page ({renderErr}).</div>;
    } else if (renderedHtml == null) {
      body = <div className="dojo3-canvas__state">Loading…</div>;
    } else {
      body = (
        <iframe
          key={nonce}
          srcDoc={renderedHtml}
          title={title}
          className="dojo3-dock__frame"
          sandbox={CANVAS_SANDBOX}
        />
      );
    }
  } else if (fileBacked) {
    if (loading && !meta) {
      body = <div className="dojo3-canvas__state">Loading…</div>;
    } else if (error) {
      body = <div className="dojo3-canvas__state dojo3-canvas__state--err">{error}</div>;
    } else if (meta) {
      if (isImage) {
        body = (
          <div className="dojo3-canvas__media">
            <img key={nonce} src={meta.inlineUrl} alt={meta.filename} />
          </div>
        );
      } else if (isPdf) {
        body = <iframe key={nonce} src={meta.inlineUrl} title={title} className="dojo3-dock__frame" />;
      } else if (meta.renderUrl) {
        // Word / Excel / CSV: rendered to HTML (a table/document) by the server.
        body = <iframe key={nonce} src={meta.renderUrl} title={title} className="dojo3-dock__frame" />;
      } else if (typeof meta.text === 'string') {
        if (MARKDOWN_EXTS.has(ext)) {
          body = (
            <div className="dojo3-canvas__doc dojo3-canvas__doc--md">
              <CanvasMarkdown content={meta.text} />
            </div>
          );
        } else if (ext === '.json') {
          // Pretty-print valid JSON; fall back to the raw text otherwise.
          let src = meta.text;
          try { src = JSON.stringify(JSON.parse(meta.text), null, 2); } catch { /* keep raw */ }
          body = <div className="dojo3-canvas__doc"><CanvasCode content={src} ext=".json" /></div>;
        } else if (PLAIN_TEXT_EXTS.has(ext)) {
          body = <div className="dojo3-canvas__doc"><pre className="dojo3-canvas__code">{meta.text}</pre></div>;
        } else {
          body = <div className="dojo3-canvas__doc"><CanvasCode content={meta.text} ext={ext} /></div>;
        }
      } else {
        // Binary / unpreviewable type (e.g. .doc, .pptx, a zip): offer the download.
        body = (
          <div className="dojo3-canvas__state">
            No preview for {ext || 'this file type'}. Download it to open it.
          </div>
        );
      }
    }
  }

  return (
    <div className="dojo3-dock__inner">
      <header className="dojo3-dock__bar">
        <span className="dojo3-dock__title" data-tip={title}>{title}</span>
        {isHtmlCanvas && (
          <div className="dojo3-dock__tabs" role="tablist" aria-label="Canvas view">
            <button
              type="button"
              role="tab"
              aria-selected={htmlView === 'rendered'}
              className={`dojo3-dock__tab ${htmlView === 'rendered' ? 'is-active' : ''}`}
              onClick={() => setHtmlView('rendered')}
              data-tip="Rendered"
            >
              <Icon name="screen" />
              <span className="dojo3-dock__tab-label">Rendered</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={htmlView === 'code'}
              className={`dojo3-dock__tab ${htmlView === 'code' ? 'is-active' : ''}`}
              onClick={() => setHtmlView('code')}
              data-tip="Code"
            >
              <Icon name="code" />
              <span className="dojo3-dock__tab-label">Code</span>
            </button>
          </div>
        )}
        <div className="dojo3-dock__actions">
          {canCopy && (
            <button
              type="button"
              className={`dojo3-dock__btn ${copied ? 'is-copied' : ''}`}
              onClick={handleCopy}
              data-tip={copied ? 'Copied' : 'Copy contents'}
              aria-label="Copy contents"
            >
              {copied ? <Icon name="check" /> : <Icon name="copy" />}
            </button>
          )}
          {canDownload && (
            <a
              className="dojo3-dock__btn"
              href={meta!.downloadUrl}
              download={meta!.filename}
              data-tip="Download"
              aria-label="Download"
            >
              <Icon name="download" />
            </a>
          )}
          <button type="button" className="dojo3-dock__btn" onClick={refresh} data-tip="Refresh" aria-label="Refresh">
            <Icon name="refresh" />
          </button>
          <button type="button" className="dojo3-dock__btn" onClick={close} data-tip="Close" aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
      </header>
      <div className="dojo3-dock__body">{body}</div>
    </div>
  );
}
