import { useState, useEffect } from 'react';
import { request } from '../lib/api';

interface OgData {
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
}

// Cache previews so we don't re-fetch on every render
const previewCache = new Map<string, OgData | null>();
/** The requests on their way: messages that carry one address ask once. */
const asked = new Map<string, Promise<OgData | null>>();

// Goes through `lib/api` (never a bare `fetch`). A failed preview still
// caches `null`: that is the point of the card, not an error to show.
function ask(url: string): Promise<OgData | null> {
  const answer = asked.get(url) ?? request<OgData>(`/og-preview?url=${encodeURIComponent(url)}`).then((res) => {
    const ogData = res.ok ? res.data : null;
    previewCache.set(url, ogData);
    return ogData;
  });
  asked.set(url, answer);
  return answer;
}

export const LinkPreview = ({ url }: { url: string }) => {
  const [data, setData] = useState<OgData | null>(previewCache.get(url) ?? null);
  const [loading, setLoading] = useState(!previewCache.has(url));
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    if (previewCache.has(url)) {
      setData(previewCache.get(url) ?? null);
      setLoading(false);
      return;
    }

    void ask(url).then((ogData) => {
      setData(ogData);
      setLoading(false);
    });
  }, [url]);

  // No preview data renders nothing: Markdown.tsx already shows the URL as an inline
  // anchor, so a fallback <a>{url}</a> here would print the same link twice in a row.
  // A card appears only for real preview content (title, description or image).
  if (loading) return null;
  if (!data || (!data.title && !data.description && !data.image)) return null;

  const hostname = (() => {
    try { return new URL(url).hostname.replace('www.', ''); } catch { return ''; }
  })();

  return (
    <a href={url} target="_blank" rel="noopener noreferrer"
      className="block my-2 well overflow-hidden no-underline hover:bg-tint transition-colors">
      {data.image && !imgError && (
        <div className="w-full h-36 overflow-hidden bg-tint">
          <img
            src={data.image}
            alt=""
            className="w-full h-full object-cover"
            onError={() => setImgError(true)}
          />
        </div>
      )}
      <div className="px-3 py-2.5">
        {(data.siteName || hostname) && (
          <p className="t-desc text-ink-3 mb-0.5 truncate">
            {data.siteName ?? hostname}
          </p>
        )}
        {data.title && (
          <p className="t-field text-ink line-clamp-2">
            {data.title}
          </p>
        )}
        {data.description && (
          <p className="t-desc text-ink-2 mt-1 line-clamp-2">
            {data.description}
          </p>
        )}
      </div>
    </a>
  );
};
