import { useState } from 'react';
import {
  splitCredentialPlaceholders,
  credentialChipTitle,
  CREDENTIAL_CHIP_LABEL,
} from '../lib/credential-placeholder';
import { copyTextToClipboard } from '../lib/clipboard';

// URL detection is split so clickable can be told from previewable.
// Clickable: http(s), ftp(s), sftp, smb, ssh, file (scheme://...) AND mailto:, tel:, sms:.
// Previewable: only http(s); other schemes have no OG metadata the preview endpoint can fetch.
/** An address up to the first of `ends`, with whole `(...)` pairs kept inside it. */
const address = (ends: string) =>
  `(?:(?:(?:https?|ftps?|sftp|smb|ssh|file):\\/\\/|(?:mailto|tel|sms):)(?:\\([^${ends}()]*\\)|[^${ends})])+)`;
const BARE_URL = address('\\s<>"\'`\\]');
const ANY_URL_RE = new RegExp(BARE_URL, 'g');
function isPreviewableUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}
// Cap previews per message: 5 cards, before chat becomes more cards than text.
// Deduped so the same URL doesn't render twice.
const MAX_PREVIEWS_PER_MESSAGE = 5;

/** The addresses of a text that get a card: each once. */
export function previewUrls(text: string): string[] {
  const urls = new Set<string>();
  for (const [raw] of text.matchAll(ANY_URL_RE)) {
    // The first address of a doubled one alone, without the trailing junk agents smear on.
    const url = splitOnRepeatedScheme(raw).primary.replace(HREF_TRAIL_JUNK_RE, '');
    if (isPreviewableUrl(url)) urls.add(url);
    if (urls.size === MAX_PREVIEWS_PER_MESSAGE) break;
  }
  return [...urls];
}

// ── Fenced Code Block ──

export const CodeBlock = ({ code, language }: { code: string; language: string }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void copyTextToClipboard(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="my-2 round-s bg-transparent border border-hair overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 bg-tint border-b border-hair t-desc">
        <span className="t-value text-ink-3">{language || 'code'}</span>
        <button
          onClick={handleCopy}
          className="link"
        >
          {copied ? 'Copied!' : 'Copy'}
        </button>
      </div>
      <pre className="px-3 py-2 t-value text-ink-2 overflow-x-auto whitespace-pre">
        {code}
      </pre>
    </div>
  );
};

// ── Source Block ──
// CodeBlock's shell (header + copy) with the body in the default sans font, word-wrapped:
// content to read, not code, copied as one unit. Agents trigger it with ```source ... ```.
export const SourceBlock = ({ body, label }: { body: string; label?: string }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void copyTextToClipboard(body).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="my-2 round-s bg-transparent border border-hair overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 bg-tint border-b border-hair t-desc">
        <span className="t-desc text-ink-3">{label || 'source'}</span>
        <button
          onClick={handleCopy}
          className="link"
        >
          {copied ? 'Copied!' : 'Copy'}
        </button>
      </div>
      <div className="px-3 py-2 t-talk text-ink whitespace-pre-wrap break-words">
        {body}
      </div>
    </div>
  );
};

// Trailing junk LLMs frequently smear onto a URL that never belongs in an href: sentence
// punctuation; backticks (a closing tick inside the href gets encoded by browsers as %60);
// quote marks; unopened closers ] } >; a stray backslash from failed escaping.
const HREF_TRAIL_JUNK_RE = /[.,;:!?`"'’”\]\}>\\]+$/;

// Agents sometimes write one URL twice with no space, which captures as one 404 href: link the first,
// leave the repeat as plain text. A different address nested inside a URL is part of that URL.
function splitOnRepeatedScheme(url: string): { primary: string; rest: string } {
  // Look for "http://" or "https://" AFTER position 8 (past the initial scheme).
  const re = /https?:\/\//g;
  const matches = Array.from(url.matchAll(re));
  if (matches.length <= 1) return { primary: url, rest: '' };
  const secondIdx = matches[1].index ?? -1;
  if (secondIdx <= 8 || !url.slice(secondIdx).startsWith(url.slice(0, secondIdx))) return { primary: url, rest: '' };
  return { primary: url.slice(0, secondIdx), rest: url.slice(secondIdx) };
}

/** A file link of this Dojo opens on the page's own address: the one written into the message may be gone. */
const onThisPage = (href: string) => href.replace(/^https?:\/\/[^/]+(?=\/api\/upload\/download\/[^/?#]+(?:[?#]|$))/, '');

// A clickable URL anchor: trailing junk splits off so "see https://example.com." links to the
// URL and shows the period as text; a doubled URL renders first as anchor, rest as plain text.
function renderUrl(url: string, key: number): React.ReactNode[] {
  const { primary, rest } = splitOnRepeatedScheme(url);
  let href = primary;
  let trailing = '';
  const trailMatch = href.match(HREF_TRAIL_JUNK_RE);
  if (trailMatch) {
    trailing = trailMatch[0];
    href = href.slice(0, href.length - trailing.length);
  }
  const out: React.ReactNode[] = [
    <a key={key} href={onThisPage(href)} target="_blank" rel="noopener noreferrer"
      className="text-busy-ink hover:underline">
      {href}
    </a>,
  ];
  if (trailing) out.push(trailing);
  if (rest) out.push(rest);
  return out;
}

// A markdown link [words](url), where visible words and href may differ; same junk rule.
function renderMarkdownLink(words: string, url: string, key: number): React.ReactNode {
  let href = url.trim();
  const trailMatch = href.match(HREF_TRAIL_JUNK_RE);
  if (trailMatch) href = href.slice(0, href.length - trailMatch[0].length);
  return (
    <a key={key} href={onThisPage(href)} target="_blank" rel="noopener noreferrer"
      className="text-busy-ink hover:underline">
      <InlineMarkdown text={words} linked />
    </a>
  );
}

// A credential the platform is holding, drawn where its value would have been. The engine
// substitutes the placeholder on the wire (see `secret-values.ts`); the DECISION of what is
// a placeholder lives in `lib/credential-placeholder.ts`, this component only draws. The
// token's literal text is deliberately absent here so the pattern can't drift from the engine's.
const CredentialChip = ({ tag }: { tag: string | null }) => (
  <span className="badge" data-tip={credentialChipTitle(tag)}>{CREDENTIAL_CHIP_LABEL}
  </span>
);

/** Words with no mark left in them, a chip where a credential stood. */
const Words = ({ text }: { text: string }) => (
  <>{splitCredentialPlaceholders(text).map((s, i) => (s.kind === 'credential' ? <CredentialChip key={i} tag={s.tag} /> : s.text))}</>
);

// ── Inline Markdown (inline code, links, bold, italic) ──

/** One sign of emphasised words: a code span counts as one, so no star inside it opens or closes anything. */
const SIGN = '(?:`[^`]+`|(?!`[^`]+`).)';
// Each pattern holds the words before the mark, then what it marks. At one place the earlier entry wins,
// so an address inside bold stays a link.
const MARKS = [
  ['code', /^(.*?)`([^`]+)`/],
  ['link', new RegExp(`^(.*?)\\[([^\\]]+)\\]\\((${address('\\s<>')})\\)`)],
  // <url>: a bare URL in angle brackets, LLMs use these to "protect" a link from formatting.
  ['url', new RegExp(`^(.*?)<(${BARE_URL})>`)],
  ['url', new RegExp(`^(.*?)(${BARE_URL})`)],
  // A sign the writer escaped is that sign; two backslashes stay, they begin a network path.
  ['sign', /^(.*?)\\([!-/:-@[\]-`{-~])/],
  ['br', /^(.*?)<br\s*\/?>/i],
  // Of three closing stars the last two are bold's, the first ends the italics inside it, unless the third opens new ones.
  ['strong', new RegExp(`^(.*?)\\*\\*(${SIGN}+?)\\*\\*(?!\\*(?!\\*|[^\\s\\p{P}\\p{S}][^*]*(?<=\\S)\\*))`, 'u')],
  // No blank just inside the stars: "2 * 3 * 4" keeps them.
  ['em', new RegExp(`^(.*?)\\*((?=\\S)${SIGN}+?(?<=\\S))\\*`)],
] as const;

/** A line with its marks drawn. `linked`: these are the words of a link, which holds no second one. */
export function InlineMarkdown({ text, linked = false }: { text: string; linked?: boolean }): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let remaining = text;
  let key = 0;

  while (remaining.length > 0) {
    const [first] = MARKS.flatMap(([mark, pattern]) => {
      const m = linked && (mark === 'link' || mark === 'url') ? null : remaining.match(pattern);
      return m ? [{ mark, m }] : [];
    }).sort((a, b) => a.m[1].length - b.m[1].length);

    if (!first) {
      parts.push(<Words key={key++} text={remaining} />);
      break;
    }

    const { mark, m } = first;
    if (m[1]) parts.push(<Words key={key++} text={m[1]} />);
    if (mark === 'code') {
      parts.push(
        <code key={key++} className="px-1.5 py-0.5 bg-transparent border border-hair round-s t-value text-busy-ink">
          <Words text={m[2]} />
        </code>,
      );
    } else if (mark === 'sign') {
      parts.push(m[2]);
    } else if (mark === 'br') {
      parts.push(<br key={key++} />);
    } else if (mark === 'link') {
      parts.push(renderMarkdownLink(m[2], m[3], key++));
    } else if (mark === 'url') {
      parts.push(...renderUrl(m[2], key++));
    } else {
      const Tag = mark;
      parts.push(
        <Tag key={key++} className={mark === 'strong' ? 'font-medium text-ink' : 'italic'}>
          <InlineMarkdown text={m[2]} linked={linked} />
        </Tag>,
      );
    }
    remaining = remaining.slice(m[0].length);
  }

  return <>{parts}</>;
}
