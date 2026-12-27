import { useEffect, useRef, useState, type ReactNode } from 'react';
import { phoneWidth, send, useBrowserStatus, useViewer } from './useBrowserViewer';
export type { BrowserStatus } from './useBrowserViewer';
import { Button, Icon, Select, Dialog, Field } from './ui';
import { useRightDock } from './RightDockProvider';

export function BrowserRequest({ agentId }: { agentId: string; }) {
  const { state } = useBrowserStatus(60000);
  const { open, dock } = useRightDock();
  if (dock?.kind === 'browser' || !state?.request || state.agent !== agentId) return null;
  return (
    <div className="card browser-invitation" role="status">
      <Icon name="globe" />
      <div>
        <div className="t-title">Your browser needs you</div>
        <span className="t-desc">{state.request.reason}</span>
      </div>
      <Button small kind="main" onClick={() => open({ kind: 'browser', agentId, request: state.request!.id })}>
        Continue in browser
      </Button>
    </div>
  );
}

export function BrowserButton({ agentId }: { agentId: string; }) {
  const { state } = useBrowserStatus(25000);
  const { open, dock, close } = useRightDock();
  if (!state?.enabled || state.agent !== agentId) return null;
  const shown = dock?.kind === 'browser';
  return (
    <Button
      kind="icon"
      className="browser-key"
      aria-pressed={shown}
      data-active={state.active}
      data-paused={state.paused || !!state.request}
      tip={state.paused || state.request ? 'Browser waiting for you' : state.active ? 'Watch browser' : 'Browser and accounts'}
      onClick={() => (shown ? close() : open({ kind: 'browser', agentId }))}
    >
      <Icon name="globe" />
    </Button>
  );
}

export function pointInFrame(x: number, y: number, rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>) {
  if (!rect.width || !rect.height) return null;
  const u = (x - rect.left) / rect.width,
    v = (y - rect.top) / rect.height;
  return u < 0 || v < 0 || u > 1 || v > 1 ? null : { x: u, y: v };
}

export function BrowserPanel({
  agentId,
  size,
  invitation,
}: {
  agentId: string;
  size?: ReactNode;
  invitation?: string;
}) {
  const { close } = useRightDock();
  const { state, refresh } = useBrowserStatus(2500);
  const { controls: { field, dialog }, continued, link, display, busy, error, connect, input, attempt, leave } = useViewer(refresh);
  const [sites, setSites] = useState<string[]>([]);
  const [name, setName] = useState('');
  const prompts = {
    forget: ['Forget account', 'Remove all saved sign-ins from this Mac for this account?', 'Forget account'],
    site: ['Forget this site', 'Clear this site’s data and shared domain cookies. This tab will go blank. Related sites may sign out too.', 'Forget site'],
    window: ['Open on Mac', 'Reopening this page in a Mac window loses unsaved form entries and other tabs. Return here when finished.', 'Open window'],
    remember: ['Remember this sign-in', `Save cookies and site data for ${sites.join(', ') || 'all open sites'} on this Mac. Future sign-ins and changes in this account are saved too. Migration exports exclude them.`, 'Remember'],
    close: ['End session', 'Close all tabs and discard unsaved drafts and downloads?', 'End session'],
  };
  const [confirm, setConfirm] = useState<keyof typeof prompts>();
  const [reply, setReply] = useState('');
  const opened = useRef(false);
  useEffect(() => {
    if (invitation && invitation === state?.request?.id && state.active && !opened.current) {
      opened.current = true;
      void connect(true, undefined, invitation);
    }
  }, [state?.request?.id, invitation, state?.active]);
  const [returned, setReturned] = useState(false);
  const keyboard = useRef<HTMLInputElement>(null);
  const askToRemember = () => void attempt(async () => {
    if (!link) return;
    setSites(await send<string[]>({ op: 'sites', id: link.id }) ?? []);
    setConfirm('remember');
  });
  const account = (change: string, value: string) =>
    attempt(async () => {
      await send({ op: 'account', change, value });
      setConfirm(undefined);
      setName('');
    });
  const active = state?.active;
  const canType = link?.take && display;
  const selected = state?.accounts?.find((a) => a.id === state.selected);
  const answer = (yes: boolean) => void attempt(async () => {
    if (!link || !dialog) return;
    await send({ op: 'answer', id: link.id, token: dialog.token, yes, text: yes ? reply : undefined }); setReply('');
  });
  const known = useRef(new Set<string>());
  useEffect(() => {
    const tabs = state?.tabs ?? [];
    const popup = tabs.find(t => t.opener && t.opener === state?.current && !known.current.has(t.id));
    if (busy) return;
    if (link?.take && popup && known.current.size) void connect(true, popup.id);
    known.current = new Set(tabs.map(t => t.id));
  }, [state?.tabs, link, busy]);
  const wheel = useRef(0), panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (returned) (panel.current?.querySelector<HTMLElement>('.browser-actions button') ?? panel.current)?.focus({ preventScroll: true });
    else if (link?.take) panel.current?.focus({ preventScroll: true });
  }, [link, returned]);
  const accept = () =>
    attempt(async () => {
      if (confirm === 'forget' && selected) await send({ op: 'account', change: 'forget', value: selected.id });
      if (confirm === 'window' && link) {
        await send({ op: 'window', id: link.id });
      }
      if (confirm === 'remember' && link) await send({ op: 'remember', id: link.id, label: name.trim() || 'Personal' });
      if (confirm === 'site' && link) await send({ op: 'forgetSite', id: link.id, site: state?.site });
      if (confirm === 'close') {
        await leave().catch(() => { });
        await send({ op: 'close' });
      }
      setConfirm(undefined);
    });
  useEffect(() => {
    if (state && (!state.enabled || state.agent !== agentId)) close();
  }, [state, agentId, close]);
  return (
    <section ref={panel} tabIndex={-1} className="browser-pane" aria-label="Agent browser">
      <header className="dojo3-dock__bar">
        <span className="dojo3-dock__title">Browser</span>
        <div className="dojo3-dock__actions">
          {link?.take && (
            <Button
              small
              kind="main"
              disabled={busy || !!dialog}
              onClick={() =>
                void attempt(async () => {
                  await leave(true);
                  setReturned(true);
                })
              }
            >
              Return to agent
            </Button>
          )}
          {size}
          <Button kind="icon" tip="Close browser panel" onClick={close}>
            <Icon name="x" />
          </Button>
        </div>
      </header>
      <div className="browser-pad">
        {invitation && !opened.current && state && state.request?.id !== invitation && (
          <p role="status">This request is no longer waiting.</p>
        )}
        {state && (
          <div className="browser-info">
            <span
              className="browser-lamp"
              data-mode={link?.take ? 'control' : state.paused ? 'paused' : active ? 'live' : 'idle'}
            />
            <div>
              <div className="t-title">
                {link?.take
                  ? 'You’re in control'
                  : state.paused || state.request
                    ? 'Waiting for you'
                    : active
                      ? 'Agent browsing'
                      : 'Browser accounts'}
              </div>
              <div className="t-desc">
                {active ? (display?.site ?? state.site) + ' · ' : ''}
                {selected?.label ?? 'Temporary session'}
              </div>
            </div>
          </div>
        )}
        {state?.signInProblem && <p className="t-desc" role="status">{state.signInProblem}</p>}
        {link?.take && state?.tabs && state.tabs.length > 1 && (
          <Field label="Open tab">
            <Select disabled={busy} value={state.current} onChange={(e) => void connect(true, e.target.value)}>
              {state.tabs.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title || 'Tab ' + (state.tabs!.indexOf(t) + 1)} · {t.site}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {error && (
          <p role="alert" className="t-desc">
            {error}
          </p>
        )}
        {state?.request && <p className="t-desc">{state.request.reason}</p>}
        {dialog && link && (
          <Dialog title="The website asks" unsaved={false} onClose={() => answer(false)}>
            <div className="browser-question">
              <p className="t-desc">{dialog.message || (dialog.type === 'beforeunload' ? 'Leave this page? Unsaved changes may be lost.' : 'The site wants confirmation.')}</p>
              {dialog.type === 'prompt' && <Field label="Reply to website"><input value={reply} onChange={e => setReply(e.target.value)} /></Field>}
              <div className="browser-actions">
                {dialog.type !== 'alert' && <Button disabled={busy} onClick={() => answer(false)}>Cancel</Button>}
                <Button kind="main" disabled={busy} onClick={() => answer(true)}>OK</Button>
              </div>
            </div>
          </Dialog>
        )}
        {active && (
          <div className="browser-preview" data-image={!!display} aria-busy={!!link && !display}>
            {display ? (
              <img
                src={display.src}
                alt="Live agent tab"
                draggable={false}
                onWheel={e => {
                  if (!canType || e.ctrlKey) return;
                  const now = performance.now();
                  if (now - wheel.current > 70) { wheel.current = now; input({ kind: 'scroll', dy: Math.max(-2000, Math.min(2000, e.deltaY)) }); }
                }}
                className={canType ? 'browser-interactive' : ''}
                onClick={(e) => {
                  if (!canType) return;
                  const point = pointInFrame(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
                  if (point) {
                    input({ kind: 'click', ...point });
                    if (!phoneWidth()) keyboard.current?.focus({ preventScroll: true });
                  }
                }}
              />
            ) : (
              <div className="browser-empty">
                <Icon name="globe" />
                <span>
                  {link
                    ? 'Connecting…'
                    : state.paused
                      ? 'Take over to continue on the same page.'
                      : 'Watch this tab or take control.'}
                </span>
              </div>
            )}
          </div>
        )}
        {field?.choices && canType && (
          <Field label="Choose on the page">
            <Select
              key={field.id}
              defaultValue=""
              onChange={(e) => input({ kind: 'choose', field: field.id, value: e.target.value })}
            >
              <option value="" disabled>
                Select an option
              </option>
              {field.choices.map((v, i) => (
                <option key={i} value={i}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {field && canType && ['date', 'time', 'datetime-local', 'month', 'week'].includes(field.type) && (
          <Field label="Set on the page">
            <input
              key={field.id}
              type={field.type}
              onBlur={(e) => {
                if (e.target.value) input({ kind: 'choose', field: field.id, value: e.target.value });
              }}
            />
          </Field>
        )}
        {canType && (
          <div className="browser-keys">
            <input
              aria-label="Type into the selected field"
              ref={keyboard}
              type="password"
              autoComplete={field?.type === 'password' ? 'current-password' : 'one-time-code'}
              placeholder="Tap the page, then type"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (
                  ['Enter', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Delete'].includes(e.key)
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  input({ kind: 'key', key: e.key });
                }
              }}
              onCompositionEnd={(e) => {
                if (e.data) input({ kind: 'text', text: e.data });
                e.currentTarget.value = '';
              }}
              onInput={(e) => {
                if ((e.nativeEvent as InputEvent).isComposing) return;
                const text = e.currentTarget.value;
                e.currentTarget.value = '';
                if (text) input({ kind: 'text', text });
              }}
            />
            {['Tab', 'Enter', 'Backspace'].map((key) => (
              <Button small key={key} onClick={() => input({ kind: 'key', key })}>
                {key === 'Backspace' ? 'Erase' : key}
              </Button>
            ))}
            <Button small aria-label="Scroll up" tip="Scroll up" onClick={() => input({ kind: 'scroll', dy: -460 })}>
              ↑
            </Button>
            <Button small aria-label="Scroll down" tip="Scroll down" onClick={() => input({ kind: 'scroll', dy: 460 })}>
              ↓
            </Button>
          </div>
        )}
        {active && (
          <div className="browser-actions">
            {!link && !state?.paused && (
              <Button disabled={busy} onClick={() => void connect(false)}>
                Watch
              </Button>
            )}
            {!link?.take && (
              <Button
                kind="main"
                disabled={busy}
                onClick={() => {
                  setReturned(false);
                  void connect(true);
                }}
              >
                Take over
              </Button>
            )}
            {link?.take && !state.visible && (
              <Button small onClick={() => setConfirm('window')}>
                Open on Mac
              </Button>
            )}
          </div>
        )}
        {returned && (
          <p className="t-desc" role="status">
            {continued ? 'Control returned. The agent can continue your request.' : 'Control returned.'}
          </p>
        )}
        {link?.take && (
          <p className="t-desc">Return control when finished. For file pickers, dragging or passkeys, try Open on Mac.</p>
        )}
        {state && !state.open && (
          <>
            <p className="t-desc">
              Choose how the next session signs in. Remembered accounts keep cookies and site data on this Mac.
            </p>
            <Field label="Account">
              <Select disabled={busy} value={state.selected ?? ''} onChange={e => void account('select', e.target.value)}>
                <option value="">Temporary session</option>
                {state.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </Select>
            </Field>
            <form className="browser-actions" onSubmit={e => { e.preventDefault(); void account('create', name); }}>
              <input placeholder="New account name" aria-label="New account name" maxLength={48} value={name} onChange={e => setName(e.target.value)} />
              <Button type="submit" disabled={busy || !name.trim()}>Remember</Button>
            </form>
            {selected && !confirm && (
              <Button kind="word" onClick={() => setConfirm('forget')}>
                Forget this account
              </Button>
            )}
          </>
        )}
        {link?.take && state && !state.selected && (
          <Button kind="word" onClick={askToRemember}>
            Remember this sign-in
          </Button>
        )}
        {link?.take && selected && (
          <Button kind="word" onClick={() => setConfirm('site')}>
            Forget this site
          </Button>
        )}
        {state?.open && !confirm && (
          <Button kind="word" disabled={busy} onClick={() => setConfirm('close')}>
            End browser session
          </Button>
        )}
        {confirm && (
          <Dialog title={prompts[confirm][0]} unsaved={false} onClose={() => setConfirm(undefined)}>
            <div className="browser-question">
              <p className="t-desc">{prompts[confirm][1]}</p>
              {confirm === 'remember' && (
                <Field label="Account name">
                  <input value={name} placeholder="Personal" maxLength={48} onChange={e => setName(e.target.value)} />
                </Field>
              )}
              <div className="browser-actions">
                <Button onClick={() => setConfirm(undefined)}>Cancel</Button>
                <Button kind={confirm === 'remember' || confirm === 'window' ? 'main' : 'danger'} disabled={busy} onClick={() => void accept()}>
                  {prompts[confirm][2]}
                </Button>
              </div>
            </div>
          </Dialog>
        )}
      </div>
    </section>
  );
}
