import { saveBlobAs } from '../lib/save-file';
import { requestRaw } from '../lib/api';
import { useEscape } from '../lib/escape';
import { Button, Icon, type IconName } from './ui';
import { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useRightDock } from './RightDockProvider';
import { formatFileSize } from './composer-restore';

interface Attachment {
  fileId: string;
  filename: string;
  mimeType: string;
  size: number;
  path: string;
  category: string;
  /** A canvas-viewable doc the agent showed, gets an "Open in canvas" chip. */
  openInCanvas?: boolean;
  /** The live screen-share viewer, gets an "Open screen" chip that re-opens it. */
  screenShare?: boolean;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const AUDIO_TYPES = new Set(['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/wave',
  'audio/x-wav', 'audio/ogg', 'audio/opus', 'audio/webm', 'audio/aac', 'audio/m4a',
  'audio/x-m4a', 'audio/mp4']);
const VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm',
  'video/x-matroska', 'video/x-msvideo']);

function isAudio(mime: string): boolean {
  return AUDIO_TYPES.has(mime) || mime.startsWith('audio/');
}
function isVideo(mime: string): boolean {
  return VIDEO_TYPES.has(mime) || mime.startsWith('video/');
}

const FILE_ICONS: Record<string, IconName> = { audio: 'music', video: 'video' };
const fileIcon = (category: string): IconName => FILE_ICONS[category] ?? 'file';

// Build the serve URL from the upload path
function getImageUrl(att: Attachment): string {
  // path is like /Users/.../uploads/{agentId}/{timestamp}_{filename}
  const parts = att.path.split('/');
  const filename = parts[parts.length - 1];
  const agentId = parts[parts.length - 2];
  return `/api/upload/file/${agentId}/${encodeURIComponent(filename)}`;
}

// Near-full-screen image viewer used for every chat image (user uploads,
// iMessage attachments, and generated images). ~90% viewport,
// dark backdrop, top-right Download + Close controls, Esc closes,
// D triggers download, clicking outside the image closes too.
const ImageLightbox = ({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) => {
  const handleDownload = useCallback(() => {
    // Build a sensible default filename. If the alt (usually the original
    // file name) already has an extension we use it directly; otherwise
    // fall back to `dojo-image-<timestamp>.png`.
    const hasExt = /\.[a-zA-Z0-9]{2,5}$/.test(alt);
    const filename = hasExt
      ? alt
      : `dojo-image-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.png`;

    // Anchor-download approach works cross-origin for same-origin URLs
    // (which our /api/upload/file/... paths are). For remote URLs or data
    // URLs the browser will still try the download attribute.
    const a = document.createElement('a');
    a.href = src;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }, [src, alt]);

  useEscape(true, onClose);
  // D downloads. The body's scroll is locked so the chat behind does not move under the viewer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === 'd' || e.key === 'D') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // Avoid hijacking browser devtools / Cmd+D bookmark shortcut
        e.preventDefault();
        handleDownload();
      }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [handleDownload, onClose]);

  // Render the lightbox at document.body via portal so its lifecycle is
  // fully independent of whichever message bubble's AttachmentChips
  // happened to open it. Without the portal, a parent re-render or a
  // CSS ancestor with `transform`/`filter`/`backdrop-filter` could clip
  // or break the fixed positioning, leaving the modal stuck mid-screen
  // with broken close behavior (the modal would stay on screen
  // until the page was refreshed).
  return createPortal(
    <div
      className="viewer fixed inset-0 z-[100] flex items-center justify-center cursor-pointer"
      onClick={onClose}
    >
      {/* The wrapper is the image's size, so the buttons sit on its top-right corner. */}
      <div className="relative inline-block cursor-default" onClick={(e) => e.stopPropagation()}>
        <img src={src} alt={alt} className="block max-w-[90vw] max-h-[88vh] object-contain round-s" />
        <div className="viewer__bar absolute top-3 right-3 flex items-center gap-2">
          <Button small tip="Download image (D)" onClick={handleDownload}>
            <Icon name="download" small />Download
          </Button>
          <Button small tip="Close (Esc)" aria-label="Close" onClick={onClose}>
            <Icon name="x" small />
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

// A file the dock cannot preview. Keep the owner-only download behind the ordinary upload route.
export function FileChip({att}:{att:Attachment}){
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const label=<><Icon name={fileIcon(att.category)}/><span className="text-ink-2 min-w-0 break-all">{att.filename}</span>
    <span className="text-ink-3 shrink-0">{formatFileSize(att.size)}</span></>;
  if(!/\/uploads\/[\w.-]+\/[^/]+$/.test(att.path))return <div className="flex items-center gap-1.5 px-2 py-1 well t-desc max-w-full">{label}</div>;
  async function download(){
    setBusy(true);setFailed(false);
    try{
      const r=await requestRaw(getImageUrl(att).slice(4),{cache:'no-store'});
      if(!r.ok||!r.response.ok)throw new Error();
      saveBlobAs(await r.response.blob(),att.filename);
    }catch{setFailed(true);}finally{setBusy(false);}
  }
  return <><Button small busy={busy} aria-label={'Download '+att.filename} onClick={()=>void download()}>{label}<Icon name="download"/></Button>
    {failed&&<span role="alert" className="t-desc">This file could not be downloaded.</span>}</>;
}

// Inline audio chip. Compact filename + size header above a native
// <audio controls> element. The /api/upload/file route streams with
// Range support so seek scrubbing works without buffering the whole
// clip first.
const AudioChip = ({ att }: { att: Attachment }) => {
  const url = getImageUrl(att); // same path-derivation as images
  return (
    <div className="flex flex-col gap-1 px-2 py-1.5 well min-w-[260px] max-w-[420px]">
      <div className="flex items-center gap-1.5 t-desc">
        <Icon name="music" />
        <span className="text-ink-2 min-w-0 break-all flex-1">{att.filename}</span>
        <span className="text-ink-3">{formatFileSize(att.size)}</span>
      </div>
      <audio controls preload="metadata" src={url} className="w-full h-8" />
    </div>
  );
};

// Inline video chip. Browser handles its own playback controls and
// poster frame. Constrained to a reasonable max-width so a single
// chip doesn't dominate the chat column.
const VideoChip = ({ att }: { att: Attachment }) => {
  const url = getImageUrl(att);
  return (
    <div className="flex flex-col gap-1 well overflow-hidden max-w-[480px]">
      <video
        controls
        preload="metadata"
        src={url}
        className="w-full max-h-[360px] bg-screen"
      />
      <div className="flex items-center gap-1.5 px-2 py-1 t-desc">
        <Icon name="video" />
        <span className="text-ink-2 min-w-0 break-all flex-1">{att.filename}</span>
        <span className="text-ink-3">{formatFileSize(att.size)}</span>
      </div>
    </div>
  );
};

// Media card (dojo3 chat): an image or video rendered as the prototype `.media`
// poster + filename/size meta row. Images open the lightbox on click; videos keep
// their native controls inside the poster region, so download/open behavior is
// preserved. Styling lives under .dojo3-stage so other surfaces are unaffected.
const ImageMediaCard = ({ att, onOpen }: { att: Attachment; onOpen: (src: string, alt: string) => void }) => {
  const url = getImageUrl(att);
  return (
    <div className="card media p-0 overflow-hidden">
      <div
        className="media__poster"
        role="button"
        tabIndex={0}
        aria-label={`Open ${att.filename}`}
        onClick={() => onOpen(url, att.filename)}
        onKeyDown={(e) => {
          // A div is not in the tab order, so Enter/Space make the poster a
          // real control; Space also scrolls, so swallow it.
          if (e.key === 'Enter' || e.key === ' ') {
            if (e.key === ' ') e.preventDefault();
            onOpen(url, att.filename);
          }
        }}
      >
        <img src={url} alt={att.filename} />
      </div>
      <div className="media__meta">
        <span>{att.filename}</span>
        <span>{formatFileSize(att.size)}</span>
      </div>
    </div>
  );
};

const VideoMediaCard = ({ att }: { att: Attachment }) => {
  const url = getImageUrl(att);
  return (
    <div className="card media p-0 overflow-hidden">
      <div className="media__poster">
        <video controls preload="metadata" src={url} className="absolute inset-0 w-full h-full object-contain bg-screen" />
      </div>
      <div className="media__meta">
        <span>{att.filename}</span>
        <span>{formatFileSize(att.size)}</span>
      </div>
    </div>
  );
};

// An agent-produced document the canvas can render: a button that (re)opens it
// in the right dock, so the user can return to it after closing the canvas.
const CanvasOpenChip = ({ att }: { att: Attachment }) => {
  const { open } = useRightDock();
  return (
    <Button
      small
      className="max-w-full"
      tip={`Open ${att.filename} in the canvas`}
      onClick={() =>
        open({
          kind: 'canvas',
          title: att.filename,
          url: `/api/upload/download/${att.fileId}?inline=1`,
          path: att.path,
          borrowed: true,
        })
      }
    >
      <Icon name="canvas" small />
      Open in canvas
      <span className="t-desc truncate max-w-[150px]">{att.filename}</span>
    </Button>
  );
};

// Re-opens the live screen-share viewer in the dock after the user closed it.
const ScreenOpenChip = () => {
  const { open } = useRightDock();
  return (
    <Button small tip="Open the shared screen" onClick={() => open({ kind: 'screen', title: 'Screen' })}>
      <Icon name="screen" small />
      Open screen
    </Button>
  );
};

export const AttachmentChips = ({
  attachments,
  variant = 'chips',
}: {
  attachments: Attachment[];
  // 'media' renders image/video attachments as prototype `.media` cards (dojo3
  // chat); 'chips' (default) keeps the compact thumbnail/native-player chips used
  // by user bubbles, agent-detail, and the technique builder.
  variant?: 'chips' | 'media';
}) => {
  const [lightboxSrc, setLightboxSrc] = useState<{ src: string; alt: string } | null>(null);

  if (!attachments || attachments.length === 0) return null;

  const screenChips = attachments.filter(a => a.screenShare);
  const canvasDocs = attachments.filter(a => a.openInCanvas && !a.screenShare);
  const images = attachments.filter(a => !a.openInCanvas && !a.screenShare && IMAGE_TYPES.has(a.mimeType));
  const audios = attachments.filter(a => !a.openInCanvas && !a.screenShare && !IMAGE_TYPES.has(a.mimeType) && isAudio(a.mimeType));
  const videos = attachments.filter(a => !a.openInCanvas && !a.screenShare && !IMAGE_TYPES.has(a.mimeType) && isVideo(a.mimeType));
  const files = attachments.filter(a =>
    !a.openInCanvas && !a.screenShare && !IMAGE_TYPES.has(a.mimeType) && !isAudio(a.mimeType) && !isVideo(a.mimeType)
  );

  if (variant === 'media') {
    return (
      <>
        {lightboxSrc && (
          <ImageLightbox src={lightboxSrc.src} alt={lightboxSrc.alt} onClose={() => setLightboxSrc(null)} />
        )}
        <div className="flex flex-col gap-2 mt-2">
          {(canvasDocs.length > 0 || screenChips.length > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {canvasDocs.map((att, i) => (
                <CanvasOpenChip key={att.fileId || `c-${i}`} att={att} />
              ))}
              {screenChips.length > 0 && <ScreenOpenChip />}
            </div>
          )}
          {images.map((att, i) => (
            <ImageMediaCard
              key={att.fileId || `m-${i}`}
              att={att}
              onOpen={(src, alt) => setLightboxSrc({ src, alt })}
            />
          ))}
          {videos.map((att, i) => (
            <VideoMediaCard key={att.fileId || `mv-${i}`} att={att} />
          ))}
          {/* Audio and non-previewable files keep the existing chip look. */}
          {(audios.length > 0 || files.length > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {audios.map((att, i) => (
                <AudioChip key={att.fileId || `a-${i}`} att={att} />
              ))}
              {files.map((att, i) => <FileChip key={att.fileId || `f-${i}`} att={att} />)}
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      {lightboxSrc && (
        <ImageLightbox src={lightboxSrc.src} alt={lightboxSrc.alt} onClose={() => setLightboxSrc(null)} />
      )}

      <div className="flex flex-wrap gap-1.5 mt-2">
        {/* Open-in-canvas docs */}
        {canvasDocs.map((att, i) => (
          <CanvasOpenChip key={att.fileId || `c-${i}`} att={att} />
        ))}
        {/* Re-open the shared screen */}
        {screenChips.length > 0 && <ScreenOpenChip />}
        {/* Image thumbnails */}
        {images.length > 0 && (
          <div className="flex gap-1">
            {images.map((att, i) => {
              const url = getImageUrl(att);
              // Stack effect for multiple images
              const isStacked = images.length > 1;
              return (
                <button
                  type="button"
                  aria-label={`Open ${att.filename}`}
                  key={att.fileId || i}
                  className={`relative cursor-pointer ${isStacked && i > 0 ? '-ml-2' : ''}`}
                  onClick={() => setLightboxSrc({ src: url, alt: att.filename })}
                >
                  <img
                    src={url}
                    alt={att.filename}
                    className="w-14 h-14 round-s object-cover border-2 border-hair"
                  />
                  {/* Count badge for stacked images */}
                  {isStacked && i === images.length - 1 && images.length > 2 && (
                    <span className="badge badge--own absolute -top-1 -right-1">{images.length}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Audio chips */}
        {audios.map((att, i) => (
          <AudioChip key={att.fileId || `a-${i}`} att={att} />
        ))}

        {/* Video chips */}
        {videos.map((att, i) => (
          <VideoChip key={att.fileId || `v-${i}`} att={att} />
        ))}

        {/* File chips */}
        {files.map((att, i) => <FileChip key={att.fileId || i} att={att} />)}
      </div>
    </>
  );
};
