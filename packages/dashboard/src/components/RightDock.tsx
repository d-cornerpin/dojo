import { type ReactNode, useState } from 'react';
import { Button, Icon, LoadFailed } from './ui';
import { useRightDock, isMediaDock, type DockSpec } from './RightDockProvider';
import { BrowserPanel } from './BrowserPanel';
import { CanvasView } from './CanvasView';
import { ScreenShareViewer } from './ScreenShareViewer';

/* The right-dock contents. Media docks (canvas/iframe) carry a refresh+close
   bar; a 'panel' dock renders its own chrome. The refresh remounts the frame
   (re-fetches the url / re-renders the html). */
type DockProps = { dock: DockSpec; size?: ReactNode };

export function RightDock({ dock, size }: DockProps) {
  // The covered document keeps its size and place: without them a browser forgets how far a page was scrolled.
  const screen = dock.kind === 'screen' ? dock : null;
  const content = screen ? screen.behind : dock;
  return <>
    {content && <div style={{ display: 'contents', visibility: screen ? 'hidden' : undefined }}>
      <DockContents dock={content} size={size} />
    </div>}
    {screen && <DockContents dock={screen} size={size} />}
  </>;
}

function DockContents({ dock, size }: DockProps) {
  const { close } = useRightDock();
  const [failed, setFailed] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // The canvas is content-aware (renders HTML / Markdown / text / images, with
  // a download button + auto-refresh); it owns its own header + body.
  if (dock.kind === 'browser') return <BrowserPanel key={dock.request??dock.agentId} invitation={dock.request} agentId={dock.agentId} size={size} />;
  if (dock.kind === 'canvas') {
    // One view per file: nothing loaded for the last one may stand under this one's name.
    return <CanvasView key={dock.url ?? dock.path} dock={dock} size={size} />;
  }

  const media = isMediaDock(dock);
  const title = dock.title ?? (
    dock.kind === 'iframe' || dock.kind === 'screenshot' ? 'Browser'
    : dock.kind === 'screen' ? 'Screen'
    : 'Panel'
  );

  let frame: React.ReactNode = null;
  if (dock.kind === 'iframe') {
    frame = <iframe key={refreshKey} src={dock.url} title={title} className="dojo3-dock__frame" />;
  } else if (dock.kind === 'screenshot') {
    // This site blocks iframe embedding, so we show a full-page screenshot
    // captured server-side. The overlay button opens the real, interactive
    // site in a new browser tab.
    frame = (
      <div className="dojo3-dock__shot-wrap">
        <div key={refreshKey} className="dojo3-dock__shot">
          {failed === dock.url ? (
            <LoadFailed what="the page picture" onRetry={() => setFailed(null)} />
          ) : <img src={dock.url} alt={title} onError={() => setFailed(dock.url)} className="dojo3-dock__shot-img" />}
        </div>
        <Button
          className="dojo3-dock__shot-open"
          tip="Open the live site in a new browser window"
          onClick={() => window.open(dock.sourceUrl, '_blank', 'noopener,noreferrer')}
        >
          Open in new window <Icon name="external" small />
        </Button>
      </div>
    );
  } else if (dock.kind === 'screen') {
    frame = <ScreenShareViewer automatic={dock.automatic} handed={dock.handed} />;
  }

  return (
    <div className="dojo3-dock__inner">
      {media && (
        <header className="dojo3-dock__bar">
          <span className="dojo3-dock__title" data-tip={title}>{title}</span>
          <div className="dojo3-dock__actions">
            {size}
            {!(dock.kind === 'screen' && dock.automatic) && <Button kind="icon" tip="Refresh" onClick={() => { setFailed(null); setRefreshKey((k) => k + 1); }}>
              <Icon name="refresh" />
            </Button>}
            <Button kind="icon" tip="Close" onClick={close}>
              <Icon name="x" />
            </Button>
          </div>
        </header>
      )}
      <div className="dojo3-dock__body">
        {dock.kind === 'panel' ? dock.content : frame}
      </div>
    </div>
  );
}
