import { useEffect, useRef, useState, useCallback } from 'react';
import RFB from '@novnc/novnc/core/rfb.js';
import { useRightDock } from './RightDockProvider';
import { ReturnMac } from './MacHandover';
import { useYours } from '../hooks/useYours';
import { type MacSignIn, getSavedVncPassword, saveVncPassword, forgetVncPassword } from '../lib/api';
import { LOW, useViewport } from '../hooks/useViewport';
import { holdKey, letGo, pressKey, showArrow, trackpad, turnWheel } from '../lib/mac-view';
import { Button, Check, Icon, Note, Loading } from './ui';

// Live view of the agent's Mac screen in the right dock. Connects to the JWT-
// gated VNC bridge (/api/screen/vnc) and renders with noVNC. View-only by
// default; "Take control" enables mouse/keyboard. With the Mac's sign-in saved in
// Settings the bridge signs in and nothing is asked here. Else the user enters the VNC
// password set on the Mac; they can opt to save it (stored encrypted in the vault),
// and a saved password is auto-filled on later connects.
//
// Zoom + pan: noVNC always runs scaleViewport (so it owns the scale and input
// mapping stays correct). We size the noVNC target to framebuffer × zoom inside
// our own scroll wrapper; noVNC fits the desktop into that at the zoom scale,
// and the wrapper scrolls to pan. No fighting noVNC's viewport math.

type ViewerStatus = 'connecting' | 'credential' | 'connected' | 'disconnected' | 'error';

const CONNECT_TIMEOUT_MS = 20_000;
const LOGIN_LINE_MS = 15_000;
// Why the view may show the Mac's login screen, and what ends that.
const SIGN_IN_LINE: Partial<Record<MacSignIn, string>> = {
  none: "Save the Mac's sign-in in Settings, Security to see its desktop here.",
  refused: 'The Mac refused the saved sign-in. Enter it again in Settings, Security to see its desktop here.',
};
const ZOOM_STEP = 1.5;
const ZOOM_MAX = 16;
// What a Mac needs and a phone's keyboard lacks; Return and the way to erase are on every phone's own.
const ARROWS = [['ArrowLeft', 'back', 'Left'], ['ArrowUp', 'up', 'Up'], ['ArrowDown', 'down', 'Down'], ['ArrowRight', 'right', 'Right']] as const;
const stay = (e: React.MouseEvent) => e.preventDefault();   // a tap on a key leaves the phone's keyboard open

export function ScreenShareViewer({ automatic, handed }: { automatic?: 'offered' | 'asked'; handed?: boolean }) {
  const { close, open } = useRightDock();
  const keepOpen = () => { if (automatic) open({ kind: 'screen' }); };
  const outerRef = useRef<HTMLDivElement | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);
  const rfbRef = useRef<RFB | null>(null);
  const touch = useViewport('(pointer: coarse)');
  const handovers = useYours().filter((i) => i.mac);
  const arrowRef = useRef<HTMLSpanElement | null>(null);
  const pointRef = useRef<() => void>();
  const connectedRef = useRef(false);
  const submittedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Saved-password (opt-in) plumbing: the fetched saved password, whether we've
  // already auto-tried it this connection, and a password queued to save once
  // the connection succeeds.
  const savedPasswordRef = useRef<string | null>(null);
  const triedSavedRef = useRef(false);
  const pendingSaveRef = useRef<string | null>(null);
  // Why the last attempt's password was refused. noVNC never asks twice: a wrong password ends the
  // connection with a security failure, so the reason is carried to the next attempt's prompt.
  const retryNoteRef = useRef('');

  const [status, setStatus] = useState<ViewerStatus>('connecting');
  const [controlling, setControlling] = useState(false);
  // A phone on its side: the picture fills the screen, and the buttons lie over it until they slide away.
  const sideways = useViewport(LOW) && touch;
  const [buttons, setButtons] = useState(true);
  const [typing, setTyping] = useState(false);
  const [command, setCommand] = useState(false);
  const fieldRef = useRef<HTMLInputElement | null>(null);
  const [loginLine, setLoginLine] = useState(false);
  const [macSignIn, setMacSignIn] = useState<MacSignIn>();
  const [needsUsername, setNeedsUsername] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [savePref, setSavePref] = useState(false);
  const [hasSaved, setHasSaved] = useState(false);
  const [error, setError] = useState('');
  // A refused save/forget: drawn beside the buttons in every status (the `error` text is for failed connects).
  const [noteError, setNoteError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState(1); // 1 = fit; >1 = zoomed in
  const zoomRef = useRef(1);
  zoomRef.current = zoom;

  const clearTimer = () => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
  };
  const armTimer = (msg: string) => {
    clearTimer();
    timerRef.current = setTimeout(() => {
      setError(msg);
      setStatus('error');
      try { rfbRef.current?.disconnect(); } catch { /* ignore */ }
    }, CONNECT_TIMEOUT_MS);
  };

  // Size the noVNC target to framebuffer × zoom (fit when zoom <= 1). noVNC fits
  // the desktop into that, so its scale = fitScale × zoom and input stays correct.
  const applyZoom = useCallback((mult: number) => {
    const rfb = rfbRef.current;
    const outer = outerRef.current;
    const screen = screenRef.current;
    if (!rfb || !outer || !screen) return;
    rfb.scaleViewport = true;

    if (mult <= 1) {
      screen.style.width = '100%';
      screen.style.height = '100%';
      return;
    }
    const d = (rfb as unknown as { _display?: { width: number; height: number } })._display;
    const fbW = d?.width ?? 0;
    const fbH = d?.height ?? 0;
    const ow = outer.clientWidth;
    const oh = outer.clientHeight;
    if (!fbW || !fbH || !ow || !oh) { screen.style.width = '100%'; screen.style.height = '100%'; return; }
    const fitScale = Math.min(ow / fbW, oh / fbH);
    screen.style.width = `${Math.round(fbW * fitScale * mult)}px`;
    screen.style.height = `${Math.round(fbH * fitScale * mult)}px`;
  }, []);

  // Two fingers enlarge the picture; the point that was between them stays there.
  const heldRef = useRef({ zoom: 1, x: 0, y: 0 });
  const pinch = (start: boolean, by: number, x: number, y: number) => {
    const rfb = rfbRef.current, outer = outerRef.current;
    if (!rfb || !outer) return;
    const picture = () => (rfb._canvas as HTMLElement).getBoundingClientRect();
    if (start) { const box = picture(); heldRef.current = { zoom: zoomRef.current, x: (x - box.left) / box.width, y: (y - box.top) / box.height }; }
    const held = heldRef.current, next = Math.min(ZOOM_MAX, Math.max(1, held.zoom * by));
    applyZoom(next);
    rfb.scaleViewport = true;   // draws it at the new size at once
    const box = picture();
    outer.scrollBy(box.left + held.x * box.width - x, box.top + held.y * box.height - y);
    setZoom(next);
  };

  useEffect(() => {
    const el = screenRef.current;
    const outer = outerRef.current;
    if (!el || !outer) return;
    connectedRef.current = false;
    submittedRef.current = false;
    triedSavedRef.current = false;
    pendingSaveRef.current = null;
    setError(''); setNeedsUsername(true); setControlling(false); setButtons(true); setStatus('connecting');

    let cancelled = false, asked = false;
    let ro: ResizeObserver | null = null;

    const start = async () => {
      // Load any saved VNC password first, so credentialsrequired can auto-fill
      // it before we ever show the prompt.
      let saved: string | null = null;
      try {
        const res = await getSavedVncPassword();
        if (res.ok) { saved = res.data.password; setMacSignIn(res.data.macSignIn); }
      } catch { /* treat as no saved password */ }
      if (cancelled) return;
      savedPasswordRef.current = saved;
      setHasSaved(!!saved);

      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const url = `${proto}://${window.location.host}/api/screen/vnc`;

      let rfb: RFB;
      try {
        rfb = new RFB(el, url, {});
      } catch {
        setError('Could not start the screen viewer.');
        setStatus('error');
        return;
      }
      showArrow(rfb);
      turnWheel(rfb);
      pointRef.current = arrowRef.current ? trackpad(rfb, arrowRef.current, outer, pinch) : undefined;
      rfb.viewOnly = true;
      rfb.scaleViewport = true;
      rfb.background = 'var(--screen)';

      armTimer('Could not reach the screen-sharing service. Is Screen Sharing enabled on the Mac?');

      rfb.addEventListener('connect', () => {
        if (cancelled) return; // a closing old connection must not disturb the current one
        clearTimer();
        connectedRef.current = true;
        // To a password that names no user macOS may answer with its login screen, and nothing it sends says so.
        setLoginLine(asked);
        timerRef.current = setTimeout(() => setLoginLine(false), LOGIN_LINE_MS);
        setStatus('connected');
        setError('');
        // Success: persist the password if the user opted in.
        const toSave = pendingSaveRef.current;
        pendingSaveRef.current = null;
        if (toSave) {
          void saveVncPassword(toSave).then((r) => {
            if (r.ok) setHasSaved(true);
            else setNoteError(`Connected, but the password could not be saved: ${r.error}`);
          }).catch((e: unknown) => {
            setNoteError(`Connected, but the password could not be saved: ${e instanceof Error ? e.message : String(e)}`);
          });
        }
      });
      rfb.addEventListener('disconnect', (ev: Event) => {
        if (cancelled) return; // a closing old connection must not disturb the current one
        clearTimer();
        setTyping(false);   // the field goes with the connection, and says nothing of it
        if (connectedRef.current) {
          setStatus('disconnected');
        } else {
          setStatus('error');
          const clean = (ev as CustomEvent).detail?.clean;
          setError((prev) => prev || (clean ? 'Disconnected.' : 'The connection closed before login.'));
        }
      });
      rfb.addEventListener('credentialsrequired', (ev: Event) => {
        if (cancelled) return; // a closing old connection must not disturb the current one
        clearTimer();
        asked = true;
        const types = (ev as CustomEvent).detail?.types;
        const wantsUsername = Array.isArray(types) ? types.includes('username') : true;
        setNeedsUsername(wantsUsername);

        const saved = savedPasswordRef.current;
        // Auto-fill a saved password once (password-only auth; not account auth).
        if (saved && !wantsUsername && !triedSavedRef.current) {
          triedSavedRef.current = true;
          retryNoteRef.current = '';
          setStatus('connecting');
          armTimer('Timed out connecting with your saved password.');
          rfb.sendCredentials({ password: saved });
          return;
        }
        // The prompt (also after a refused password, carried over from the last attempt).
        if (retryNoteRef.current) {
          setError(retryNoteRef.current);
          retryNoteRef.current = '';
        }
        setStatus('credential');
      });
      rfb.addEventListener('securityfailure', (ev: Event) => {
        if (cancelled) return; // a closing old connection must not disturb the current one
        clearTimer();
        const reason = (ev as CustomEvent).detail?.reason;
        if (triedSavedRef.current && !submittedRef.current) {
          // The saved password was refused: forget it so the next Reconnect asks for it again.
          savedPasswordRef.current = null;
          setHasSaved(false);
          void forgetStored();
          retryNoteRef.current = 'Your saved password no longer works. Enter it again.';
          setSavePref(true);
        } else if (submittedRef.current) {
          retryNoteRef.current = 'Incorrect password. Try again.';
        }
        setError(retryNoteRef.current || reason || 'Login failed. Check the VNC password.');
        setStatus('error');
      });

      rfbRef.current = rfb;

      // Reapply zoom on wrapper resize (the fit scale depends on the dock size).
      ro = new ResizeObserver(() => {
        if (connectedRef.current && zoomRef.current > 1) applyZoom(zoomRef.current);
      });
      ro.observe(outer);
    };
    void start();

    return () => {
      cancelled = true;
      clearTimer();
      if (ro) ro.disconnect();
      try { rfbRef.current?.disconnect(); } catch { /* ignore */ }
      rfbRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  useEffect(() => {
    if (status === 'connected') applyZoom(zoom);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, status]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const rfb = rfbRef.current;
    if (!rfb || !password || (needsUsername && !username)) return;
    submittedRef.current = true;
    // Queue the save only for password-only auth and only if opted in; it's
    // persisted once 'connect' fires (so we never save a password that failed).
    pendingSaveRef.current = (savePref && !needsUsername) ? password : null;
    setError('');
    setStatus('connecting');
    armTimer('Timed out connecting. Check the VNC password, or that Screen Sharing is on.');
    rfb.sendCredentials(needsUsername ? { username, password } : { password });
  };

  // While the phone's keyboard is up, a touch on the picture must not take the focus from it.
  const keyboardUp = (up: boolean) => {
    const rfb = rfbRef.current;
    if (rfb) { rfb.focusOnClick = !up; if (!up) letGo(rfb); }
    setTyping(up);
    setCommand(false);
  };
  const press = (key: string) => {
    if (rfbRef.current) pressKey(rfbRef.current, key);
    setCommand(false);
  };
  const typed = (e: React.FormEvent<HTMLInputElement>) => {
    const field = e.currentTarget;
    // The field always holds one space, so that a phone has something to erase and says so.
    if ((e.nativeEvent as InputEvent).inputType?.startsWith('delete')) press('Backspace');
    else for (const letter of field.value.replace(' ', '')) press(letter);
    field.value = ' ';
  };

  // The phone's keyboard lies over the page: as much as it covers of the picture can be scrolled past, and the pointer stays above it.
  const coveredRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const seen = window.visualViewport, outer = outerRef.current, covered = coveredRef.current;
    if (!typing || !seen || !outer || !covered) return;
    const fit = () => {
      const height = Math.max(0, outer.getBoundingClientRect().bottom - seen.offsetTop - seen.height);
      covered.style.height = outer.style.scrollPaddingBottom = `${height}px`;
      arrowRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    seen.addEventListener('resize', fit);
    return () => { seen.removeEventListener('resize', fit); covered.style.height = outer.style.scrollPaddingBottom = ''; };
  }, [typing]);

  const control = (on: boolean) => {
    const rfb = rfbRef.current;
    if (!rfb) return;
    if (on) { keepOpen(); setLoginLine(false); }
    keyboardUp(false);   // lets go of what is held, so it comes before the view only watches
    rfb.viewOnly = !on;
    setControlling(on);
    setButtons(!on);
    if (on) { pointRef.current?.(); try { rfb.focus(); } catch { /* ignore */ } }
  };
  // He gave the Mac back here, or the hand-over ended elsewhere (another device, his answer in the chat): from now on he only watches.
  const lent = handovers.length > 0;
  useEffect(() => {
    const givenBack = () => control(false);
    if (!lent) givenBack();
    window.addEventListener('dojo-mac-returned', givenBack);
    return () => window.removeEventListener('dojo-mac-returned', givenBack);
  }, [lent]);

  // Ask the vault to forget the password; only a yes clears it from the screen. A refusal keeps
  // the "Forget password" button and says why, because the next connect would auto-fill it again.
  const forgetStored = async () => {
    setNoteError('');
    try {
      const r = await forgetVncPassword();
      if (r.ok) { savedPasswordRef.current = null; setHasSaved(false); return; }
      setHasSaved(true);
      setNoteError(`The saved password could not be forgotten: ${r.error}`);
    } catch (e) {
      setHasSaved(true);
      setNoteError(`The saved password could not be forgotten: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const forgetSaved = () => { void forgetStored(); };

  const cancel = () => {
    clearTimer();
    try { rfbRef.current?.disconnect(); } catch { /* ignore */ }
    close();
  };

  const reconnect = () => {
    setNoteError('');
    clearTimer();
    try { rfbRef.current?.disconnect(); } catch { /* ignore */ }
    setPassword('');
    setZoom(1);
    setAttempt((a) => a + 1);
  };

  const zoomIn = () => setZoom((z) => Math.min(ZOOM_MAX, z <= 1 ? ZOOM_STEP : z * ZOOM_STEP));
  const zoomOut = () => setZoom((z) => Math.max(1, z / ZOOM_STEP));
  const zoomFit = () => setZoom(1);

  // A view nobody asked for does not stand there with a failure: it folds, and Watch Mac shows why.
  useEffect(() => { if (automatic === 'offered' && status === 'error') close(); }, [automatic, status, close]);

  const keyboardKey = (
    <Button small kind={typing ? 'main' : 'quiet'} aria-pressed={typing} aria-label="Keyboard" tip="Type on the Mac with this phone's keyboard"
      onClick={() => typing ? fieldRef.current?.blur() : fieldRef.current?.focus()}><Icon name="keyboard" /></Button>
  );
  const signInLine = macSignIn && SIGN_IN_LINE[macSignIn];
  const showCancel = status === 'connecting' || status === 'credential';

  // A view that opened by itself never covers the chat: it fills the screen once he keeps it or takes control.
  const full = sideways && !automatic && (!handed || controlling) && status === 'connected';

  return (
    <div className={`flex flex-col h-full ${full ? 'mac-full' : ''}`}>
      {/* While he types, the keys stand here instead: a phone has no room for both. Under a finger the bar is one line of buttons: a pinch zooms there. */}
      <div data-away={!buttons} className={`mac-buttons flex flex-wrap items-center gap-2 px-2.5 py-1.5 ${typing ? 'hidden' : ''}`}>
        {!touch && status === 'connected' && <span className="badge badge--good">{automatic ? 'Live' : 'Connected'}</span>}
        {status === 'connecting' && <Loading inline label="Connecting..." />}
        {status === 'disconnected' && <span className="t-desc">Disconnected</span>}
        {noteError && <span className="t-desc text-error-ink">{noteError}</span>}

        {!touch && !automatic && status === 'connected' && (
          <div className="flex items-center gap-1">
            <Button kind="icon" small tip="Zoom out" onClick={zoomOut} disabled={zoom <= 1}><Icon name="minus" small /></Button>
            <Button kind="word" small aria-pressed={zoom <= 1} tip="Fit to window" onClick={zoomFit}>
              {zoom > 1 ? `${zoom.toFixed(1)}×` : 'Fit'}
            </Button>
            <Button kind="icon" small tip="Zoom in" onClick={zoomIn} disabled={zoom >= ZOOM_MAX}><Icon name="plus" small /></Button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1 ml-auto">
          {automatic && <Button kind="word" small tip="Keep watching after the agent finishes and show all controls" onClick={keepOpen}>Keep open</Button>}
          {/* Only where that password was asked for, and only while he watches. */}
          {hasSaved && !needsUsername && ((!automatic && status === 'connected' && !controlling && !handovers.length) || status === 'error') && (
            <Button kind="word" small tip="Forget the saved VNC password on this Dojo" onClick={forgetSaved}>
              Forget password
            </Button>
          )}
          {status === 'connected' && (
            <>
              {!automatic && <Button kind="danger" small aria-label="Disconnect" tip="End the screen share and close" onClick={cancel}>{touch ? <Icon name="x" /> : 'Disconnect'}</Button>}
              {touch && controlling && keyboardKey}
              {handovers.map((item) => <ReturnMac key={item.id} item={item} label={handovers.length > 1 ? `Return to ${item.agentName}` : undefined} />)}
              <Button kind={controlling && !handovers.length ? 'main' : 'quiet'} small aria-label={controlling ? 'Release control' : 'Take control'} tip={controlling ? 'Stop sending mouse/keyboard' : 'Send mouse/keyboard to this Mac'} onClick={() => control(!controlling)}>
                {!controlling ? 'Take control' : touch ? 'Release' : 'Release control'}
              </Button>
            </>
          )}
          {(status === 'error' || status === 'disconnected') && <Button small onClick={reconnect}>Reconnect</Button>}
          {showCancel && <Button kind="word" small onClick={cancel}>Cancel</Button>}
        </div>
        {status === 'connected' && loginLine && (
          <p className="t-desc w-full">If the Mac shows its login screen, sign in there with your Mac account. {signInLine}</p>
        )}
      </div>

      {status === 'credential' && (
        <form onSubmit={submit} className="flex flex-col items-start gap-2 p-3">
          <p className="t-body text-ink-2">Enter the screen-sharing password set on this Mac.</p>
          {signInLine && <p className="t-desc">{signInLine}</p>}
          {error && <Note kind="error">{error}</Note>}
          {needsUsername && (
            <input type="text" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus={!automatic} placeholder="Username" aria-label="Username" autoComplete="off" />
          )}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus={!automatic && !needsUsername} placeholder="VNC password" aria-label="VNC password" />
          {!needsUsername && (
            <Check label="Save this password (encrypted, filled in next time)" checked={savePref} onChange={setSavePref} />
          )}
          <Button kind="main" small type="submit">Connect</Button>
        </form>
      )}

      {status === 'error' && <Note kind="error" className="p-3">{error || 'Connection error.'}</Note>}

      {touch && controlling && status === 'connected' && (
        <div className={typing ? 'flex flex-wrap items-center gap-1 px-2.5 py-1.5' : ''} role="group" aria-label="Keys of the Mac" onMouseDown={stay}>
          {/* What is typed goes to the Mac and never stands here. A password field keeps the phone from correcting or guessing words. */}
          <input ref={fieldRef} type="password" className="sr-only" aria-label="Type on the Mac" autoComplete="one-time-code" enterKeyHint="go" defaultValue=" "
            onFocus={(e) => { e.currentTarget.setSelectionRange(1, 1); keyboardUp(true); }} onBlur={() => keyboardUp(false)}
            onInput={typed} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); press('Enter'); } }} />
          {typing && <>
            {keyboardKey}
            <Button small onClick={() => press('Escape')}>Esc</Button>
            <Button small onClick={() => press('Tab')}>Tab</Button>
            <Button small kind={command ? 'main' : 'quiet'} aria-pressed={command} tip="Held for the next key or click"
              onClick={() => { if (rfbRef.current) holdKey(rfbRef.current, 'Command', !command); setCommand(!command); }}>Command</Button>
            <span className="flex gap-1">
              {ARROWS.map(([key, icon, name]) => <Button key={key} kind="icon" small tip={name} onClick={() => press(key)}><Icon name={icon} small /></Button>)}
            </span>
          </>}
        </div>
      )}

      <div ref={outerRef} className="relative flex-1 min-h-0 overflow-auto bg-screen">
        {/* A key let go after the focus has left the picture is never heard here. */}
        <div ref={screenRef} onBlur={() => { if (rfbRef.current) letGo(rfbRef.current); }} className={`relative overflow-clip w-full h-full ${touch ? 'min-w-full min-h-full' : ''}`}>
          {touch && <span ref={arrowRef} className="mac-pointer" hidden={!controlling}><Icon name="pointer" solid /></span>}
        </div>
        <div ref={coveredRef} />
      </div>
      {full && !typing && (
        <Button className="mac-tab" tip={buttons ? 'Hide the buttons' : 'Show the buttons'} aria-expanded={buttons} onClick={() => setButtons(!buttons)}>
          <Icon name={buttons ? 'up' : 'menu'} />
        </Button>
      )}
    </div>
  );
}
