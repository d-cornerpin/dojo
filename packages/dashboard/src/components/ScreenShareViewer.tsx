import { useEffect, useRef, useState, useCallback } from 'react';
import RFB from '@novnc/novnc/core/rfb.js';
import { useRightDock } from './RightDockProvider';
import { getSavedVncPassword, saveVncPassword, forgetVncPassword } from '../lib/api';
import { letGo, showArrow } from '../lib/mac-view';
import { Button, Check, Icon, Note, Loading } from './ui';

// Live view of the agent's Mac screen in the right dock. Connects to the JWT-
// gated VNC bridge (/api/screen/vnc) and renders with noVNC. View-only by
// default; "Take control" enables mouse/keyboard. The user enters the VNC
// password set on the Mac (the second factor); they can opt to save it (stored
// encrypted in the vault), and a saved password is auto-filled on later connects.
//
// Zoom + pan: noVNC always runs scaleViewport (so it owns the scale and input
// mapping stays correct). We size the noVNC target to framebuffer × zoom inside
// our own scroll wrapper; noVNC fits the desktop into that at the zoom scale,
// and the wrapper scrolls to pan. No fighting noVNC's viewport math.

type ViewerStatus = 'connecting' | 'credential' | 'connected' | 'disconnected' | 'error';

const CONNECT_TIMEOUT_MS = 20_000;
const LOGIN_LINE_MS = 15_000;
const ZOOM_STEP = 1.5;
const ZOOM_MAX = 16;

export function ScreenShareViewer({ automatic }: { automatic?: 'offered' | 'asked' }) {
  const { close, open } = useRightDock();
  const keepOpen = () => { if (automatic) open({ kind: 'screen' }); };
  const outerRef = useRef<HTMLDivElement | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);
  const rfbRef = useRef<RFB | null>(null);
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
  const [loginLine, setLoginLine] = useState(false);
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

  useEffect(() => {
    const el = screenRef.current;
    const outer = outerRef.current;
    if (!el || !outer) return;
    connectedRef.current = false;
    submittedRef.current = false;
    triedSavedRef.current = false;
    pendingSaveRef.current = null;
    setError(''); setControlling(false); setStatus('connecting');

    let cancelled = false;
    let ro: ResizeObserver | null = null;

    const start = async () => {
      // Load any saved VNC password first, so credentialsrequired can auto-fill
      // it before we ever show the prompt.
      let saved: string | null = null;
      try {
        const res = await getSavedVncPassword();
        if (res.ok) saved = res.data.password;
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
      rfb.viewOnly = true;
      rfb.scaleViewport = true;
      rfb.background = 'var(--screen)';

      armTimer('Could not reach the screen-sharing service. Is Screen Sharing enabled on the Mac?');

      rfb.addEventListener('connect', () => {
        if (cancelled) return; // a closing old connection must not disturb the current one
        clearTimer();
        connectedRef.current = true;
        // macOS may answer with its login screen, and nothing it sends says so.
        setLoginLine(true);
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

  const control = (on: boolean) => {
    const rfb = rfbRef.current;
    if (!rfb) return;
    if (on) { keepOpen(); setLoginLine(false); }
    else letGo(rfb);
    rfb.viewOnly = !on;
    setControlling(on);
    if (on) { try { rfb.focus(); } catch { /* ignore */ } }
  };
  // He gave the Mac back in Activity: from here he only watches.
  useEffect(() => {
    const givenBack = () => control(false);
    window.addEventListener('dojo-mac-returned', givenBack);
    return () => window.removeEventListener('dojo-mac-returned', givenBack);
  }, []);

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

  const showCancel = status === 'connecting' || status === 'credential';

  return (
    <div className="flex flex-col h-full">
      <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5">
        {status === 'connected' && <span className="badge badge--good">{automatic ? 'Live' : 'Connected'}</span>}
        {status === 'connecting' && <Loading inline label="Connecting..." />}
        {status === 'disconnected' && <span className="t-desc">Disconnected</span>}
        {noteError && <span className="t-desc text-error-ink">{noteError}</span>}

        {!automatic && status === 'connected' && (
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
          {hasSaved && ((!automatic && status === 'connected') || status === 'error') && (
            <Button kind="word" small tip="Forget the saved VNC password on this Dojo" onClick={forgetSaved}>
              Forget password
            </Button>
          )}
          {status === 'connected' && (
            <>
              {!automatic && <Button kind="danger" small tip="End the screen share and close" onClick={cancel}>Disconnect</Button>}
              <Button kind={controlling ? 'main' : 'quiet'} small tip={controlling ? 'Stop sending mouse/keyboard' : 'Send mouse/keyboard to this Mac'} onClick={() => control(!controlling)}>
                {controlling ? 'Release control' : 'Take control'}
              </Button>
            </>
          )}
          {(status === 'error' || status === 'disconnected') && <Button small onClick={reconnect}>Reconnect</Button>}
          {showCancel && <Button kind="word" small onClick={cancel}>Cancel</Button>}
        </div>
      </div>

      {status === 'connected' && loginLine && (
        <p className="t-desc px-3 pb-1.5">If the Mac shows its login screen, sign in there with your Mac account.</p>
      )}

      {status === 'credential' && (
        <form onSubmit={submit} className="flex flex-col items-start gap-2 p-3">
          <p className="t-body text-ink-2">Enter the screen-sharing password set on this Mac.</p>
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

      <div ref={outerRef} className="relative flex-1 min-h-0 overflow-auto bg-screen">
        {/* A key let go after the focus has left the picture is never heard here. */}
        <div ref={screenRef} onBlur={() => { if (rfbRef.current) letGo(rfbRef.current); }} className="w-full h-full" />
      </div>
    </div>
  );
}
