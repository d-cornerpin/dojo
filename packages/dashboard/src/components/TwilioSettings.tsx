import { useEffect, useState, useCallback } from 'react';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { usePanelCollapse } from '../hooks/usePanelCollapse';
import { copyTextToClipboard } from '../lib/clipboard';
import { AddForm } from './AddForm';
import { Button, Field, Icon, LoadFailed, Loading, Note, Question, Row, Select, Switch, SwitchRow } from './ui';

// Settings > Channels: the Twilio card (connect with a SID and token, then features, numbers, safe lists, webhooks).

export const TwilioSettings = () => {
  const toast = useToast();
  const [config, setConfig] = useState<api.TwilioConfigDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sid, setSid] = useState('');
  const [token, setToken] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [asking, setAsking] = useState(false);
  const { isCollapsed, toggle } = usePanelCollapse('channels.collapse.twilio', true);
  const collapsed = isCollapsed('twilio');

  const load = useCallback(async () => {
    const r = await api.getTwilioConfigApi();
    setLoadError(r.ok ? null : r.error);
    if (r.ok) setConfig(r.data);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const handleConnect = async () => {
    if (!sid.trim() || !token.trim()) {
      toast.error('Account SID and Auth Token are both required.');
      return;
    }
    setSaving(true);
    const r = await api.saveTwilioCredentialsApi(sid.trim(), token.trim());
    setSaving(false);
    if (!r.ok) {
      toast.error(`Twilio connect failed: ${r.error}`);
      return;
    }
    toast.success(`Twilio connected${r.data.friendlyName ? ` (${r.data.friendlyName})` : ''}.`);
    setToken('');
    void load();
  };

  const handleTest = async () => {
    setTesting(true);
    const r = await api.testTwilioConnectionApi(
      sid.trim() || undefined,
      token.trim() || undefined,
    );
    setTesting(false);
    if (!r.ok) {
      toast.error(`Test failed: ${r.error}`);
      return;
    }
    toast.info(`Twilio reachable${r.data.friendlyName ? ` (${r.data.friendlyName})` : ''}.`);
  };

  const handleDisconnect = async () => {
    setAsking(false);
    setDisconnecting(true);
    const r = await api.clearTwilioCredentialsApi();
    setDisconnecting(false);
    if (!r.ok) {
      toast.error(`Disconnect failed: ${r.error}`);
      return;
    }
    toast.success('Twilio disconnected.');
    setSid('');
    setToken('');
    void load();
  };

  const handlePatch = async (patch: api.TwilioSettingsPatchDto) => {
    const r = await api.patchTwilioSettingsApi(patch);
    if (!r.ok) {
      toast.error(`Save failed: ${r.error}`);
      return;
    }
    setConfig(r.data);
  };

  if (!config) {
    return (
      <div className="card space-y-3">
        <Row title name="Twilio" help="Beta" />
        {loadError ? <LoadFailed what="your Twilio settings" error={loadError} onRetry={load} /> : <Loading />}
      </div>
    );
  }

  return (
    <div className={`card space-y-3 ${collapsed ? '' : 'card--open'}`}>
      <Row
        title
        name="Twilio"
        help="Beta"
        open={!collapsed}
        onToggle={() => toggle('twilio')}
        control={<>
          {config.configured && <span className="badge badge--good">Connected</span>}
          <Switch label="Enable Twilio" on={config.enabled} onChange={(on) => void handlePatch({ enabled: on })} />
        </>}
      >
        <p className="t-desc">Texts and phone calls for your agent. Personal accounts only. No call recording.</p>

        {config.enabled && !config.configured && (
          <ConnectForm
            sid={sid}
            token={token}
            onChangeSid={setSid}
            onChangeToken={setToken}
            onTest={handleTest}
            onConnect={handleConnect}
            testing={testing}
            saving={saving}
          />
        )}

        {config.enabled && config.configured && (
          <>
            <div>
              <SwitchRow name="SMS" on={config.smsEnabled} onChange={v => void handlePatch({ smsEnabled: v })} />
              <SwitchRow name="Voice calls" on={config.voiceEnabled} onChange={v => void handlePatch({ voiceEnabled: v })} />
            </div>
            <NumbersSection config={config} reload={load} />
            <VoiceSettingsSection config={config} onPatch={handlePatch} />
            <SafeSenderSection kind="sms" />
            <SafeSenderSection kind="voice" />
            <WebhookSection config={config} />
            <div className="border-t border-hair">
              <Row
                name="Account"
                help={`SID ${config.accountSid?.slice(0, 12)}...`}
                control={!asking && <Button kind="danger" small busy={disconnecting} onClick={() => setAsking(true)}>Disconnect</Button>}
              >
                {asking && (
                  <Question
                    ask="Disconnect Twilio? The Auth Token is erased and texts and calls stop. Numbers and safe lists are kept."
                    yes="Disconnect" onYes={() => void handleDisconnect()} onCancel={() => setAsking(false)} />
                )}
              </Row>
            </div>
          </>
        )}
      </Row>

      {collapsed && config.configured && (
        config.numbers.length > 0 ? (
          <div className="space-y-2">
            {config.numbers.map(n => (
              <div key={n.number} className="flex items-center gap-2 t-body text-ink-2">
                <span className="dot" />
                <span>{n.number}</span>
                {n.isDefault && <span className="t-desc">default</span>}
              </div>
            ))}
          </div>
        ) : (
          <p className="t-desc">Connected, no numbers yet</p>
        )
      )}
      {collapsed && !config.configured && config.enabled && <p className="t-desc">On, not connected</p>}
    </div>
  );
};

// ── Subcomponents ──

const ConnectForm = ({
  sid, token, onChangeSid, onChangeToken, onTest, onConnect, testing, saving,
}: {
  sid: string; token: string;
  onChangeSid: (v: string) => void; onChangeToken: (v: string) => void;
  onTest: () => void; onConnect: () => void;
  testing: boolean; saving: boolean;
}) => (
  <div className="space-y-2">
    <Field label="Account SID">
      <input
        value={sid}
        onChange={e => onChangeSid(e.target.value)}
        placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"

        autoComplete="off"
      />
    </Field>
    <Field label="Auth Token">
      <input
        type="password"
        value={token}
        onChange={e => onChangeToken(e.target.value)}
        placeholder="••••••••"

        autoComplete="new-password"
      />
    </Field>
    <div className="flex items-center gap-2">
      <Button small busy={testing} onClick={onTest} disabled={testing || !sid.trim() || !token.trim()}>Test</Button>
      <Button kind="main" small busy={saving} onClick={onConnect} disabled={saving || !sid.trim() || !token.trim()}>Connect</Button>
    </div>
    <p className="t-desc">
      Get both at <a href="https://console.twilio.com" target="_blank" rel="noopener noreferrer" className="link">console.twilio.com</a>. The token is stored encrypted.
    </p>
  </div>
);

const NumbersSection = ({ config, reload }: { config: api.TwilioConfigDto; reload: () => Promise<void> }) => {
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [newNumber, setNewNumber] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);

  const clearForm = () => { setNewNumber(''); setNewLabel(''); };

  const handleAdd = async (): Promise<boolean> => {
    setAdding(true);
    const r = await api.upsertTwilioNumberApi(newNumber.trim(), {
      label: newLabel.trim() || null,
      is_default: config.numbers.length === 0,
    });
    setAdding(false);
    if (!r.ok) { toast.error(`Add failed: ${r.error}`); return false; }
    clearForm();
    void reload();
    return true;
  };

  const handleRemove = async (number: string) => {
    setRemoving(null);
    const r = await api.removeTwilioNumberApi(number);
    if (!r.ok) { toast.error(`Remove failed: ${r.error}`); return; }
    void reload();
  };

  const saveNumber = async (number: string, patch: Parameters<typeof api.upsertTwilioNumberApi>[1]) => {
    const r = await api.upsertTwilioNumberApi(number, patch);
    if (!r.ok) { toast.error(`Save failed: ${r.error}`); return; }
    void reload();
  };

  return (
    <div className="border-t border-hair pt-3 flex flex-col gap-2">
      <h4 className="t-label">Phone numbers</h4>
      {config.numbers.length === 0 && <p className="t-desc">No numbers yet.</p>}
      {config.numbers.length > 0 && (
        <div>
          {config.numbers.map(n => (
            <Row
              key={n.number}
              name={n.number}
              help={n.label ?? undefined}
              control={<>
                {n.isDefault
                  ? <span className="badge badge--on">default</span>
                  : <Button kind="word" small onClick={() => void saveNumber(n.number, { is_default: true })}>make default</Button>}
                <Button kind="icon" small tip={`Remove ${n.number}`} onClick={() => setRemoving(n.number)}><Icon name="x" small /></Button>
              </>}
            >
              {removing === n.number && (
                <Question ask={`Remove ${n.number}?`} yes="Remove" onYes={() => void handleRemove(n.number)} onCancel={() => setRemoving(null)} />
              )}
              <div className="pl-3">
                <SwitchRow name="SMS" label={`SMS on ${n.number}`} on={n.smsEnabled} onChange={(on) => void saveNumber(n.number, { sms_enabled: on })} />
                <SwitchRow name="Voice" label={`Voice on ${n.number}`} on={n.voiceEnabled} onChange={(on) => void saveNumber(n.number, { voice_enabled: on })} />
              </div>
            </Row>
          ))}
        </div>
      )}
      <AddForm label="Add number" ready={!!newNumber.trim()} busy={adding} onAdd={handleAdd} onCancel={clearForm}>
        <Field label="New number">
          <input value={newNumber} onChange={e => setNewNumber(e.target.value)} placeholder="+12025550110" />
        </Field>
        <Field label="Label (optional)">
          <input value={newLabel} onChange={e => setNewLabel(e.target.value)} placeholder="e.g. main, work" />
        </Field>
      </AddForm>
    </div>
  );
};

export const VoiceSettingsSection = ({ config, onPatch }: { config: api.TwilioConfigDto; onPatch: (p: api.TwilioSettingsPatchDto) => Promise<void> }) => {
  // Type into a local draft and save on blur: the PATCH answer replaces `config`.
  const [minutes, setMinutes] = useState(String(config.voiceMaxMinutesPerCall));
  const [greeting, setGreeting] = useState(config.voiceVoicemailGreeting);
  useEffect(() => setMinutes(String(config.voiceMaxMinutesPerCall)), [config.voiceMaxMinutesPerCall]);
  useEffect(() => setGreeting(config.voiceVoicemailGreeting), [config.voiceVoicemailGreeting]);
  return (
    <div className="border-t border-hair pt-3 space-y-2">
      <h4 className="t-label">Calls</h4>
      <Field label="Unknown callers">
        <Select value={config.voiceUnknownCallerAction} onChange={e => onPatch({ voiceUnknownCallerAction: e.target.value as 'reject' | 'voicemail' | 'agent' })}>
          <option value="reject">Reject the call</option>
          <option value="voicemail">Take a voicemail</option>
          <option value="agent">Anyone can reach your agent</option>
        </Select>
      </Field>
      <Field label="Max call duration (minutes)">
        <input
          type="number"
          min={1}
          max={120}
          value={minutes}
          onChange={e => setMinutes(e.target.value)}
          onBlur={() => {
            const n = Number(minutes);
            if (Number.isInteger(n) && n >= 1 && n <= 120 && n !== config.voiceMaxMinutesPerCall) void onPatch({ voiceMaxMinutesPerCall: n });
            else setMinutes(String(config.voiceMaxMinutesPerCall));
          }}
        />
      </Field>
      {config.voiceUnknownCallerAction === 'voicemail' && (
        <Field label="Voicemail greeting">
          <textarea
            value={greeting}
            onChange={e => setGreeting(e.target.value)}
            onBlur={() => {
              if (greeting !== config.voiceVoicemailGreeting) void onPatch({ voiceVoicemailGreeting: greeting });
            }}
            rows={3}
          />
        </Field>
      )}
    </div>
  );
};

const SafeSenderSection = ({ kind }: { kind: 'sms' | 'voice' }) => {
  const toast = useToast();
  const [list, setList] = useState<api.TwilioSafeSenderDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newAddress, setNewAddress] = useState('');

  const reload = useCallback(async () => {
    setLoading(true);
    const r = kind === 'sms' ? await api.listTwilioSmsSafeSendersApi() : await api.listTwilioVoiceSafeCallersApi();
    setLoadError(r.ok ? null : r.error);
    if (r.ok) setList(r.data);
    setLoading(false);
  }, [kind]);

  useEffect(() => { void reload(); }, [reload]);

  const clearForm = () => { setNewName(''); setNewAddress(''); };

  const handleAdd = async (): Promise<boolean> => {
    const r = kind === 'sms'
      ? await api.addTwilioSmsSafeSenderApi({ name: newName.trim(), address: newAddress.trim() })
      : await api.addTwilioVoiceSafeCallerApi({ name: newName.trim(), address: newAddress.trim() });
    if (!r.ok) { toast.error(`Add failed: ${r.error}`); return false; }
    if (!r.data.added) toast.info('Already on the list.');
    clearForm();
    void reload();
    return true;
  };

  const handleRemove = async (address: string) => {
    const r = kind === 'sms' ? await api.removeTwilioSmsSafeSenderApi(address) : await api.removeTwilioVoiceSafeCallerApi(address);
    if (!r.ok) { toast.error(`Remove failed: ${r.error}`); return; }
    void reload();
  };

  return (
    <div className="border-t border-hair pt-3 flex flex-col gap-2">
      <h4 className="t-label">{kind === 'sms' ? 'People your agent may text' : 'Safe callers'}</h4>
      <p className="t-desc">
        {kind === 'sms'
          ? 'Your agent may text these numbers on its own and auto-reply to them. Others only show as notices.'
          : 'Your agent picks up calls from these numbers. Everyone else follows the unknown-caller setting.'}
      </p>
      {loading ? <Loading /> : loadError ? (
        <LoadFailed what={kind === 'sms' ? 'the people your agent may text' : 'the safe callers'} error={loadError} onRetry={reload} />
      ) : list.length === 0 ? <p className="t-desc">Nobody yet.</p> : (
        <div>
          {list.map(s => (
            <Row
              key={s.address}
              name={s.name}
              help={s.address}
              control={<>
                {s.is_primary && <span className="badge">primary</span>}
                <Button kind="icon" small tip={`Remove ${s.name}`} onClick={() => void handleRemove(s.address)}><Icon name="x" small /></Button>
              </>}
            />
          ))}
        </div>
      )}
      <AddForm label={kind === 'sms' ? 'Add person' : 'Add caller'} ready={!!newName.trim() && !!newAddress.trim()} onAdd={handleAdd} onCancel={clearForm}>
        <Field label="Name">
          <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Their name" />
        </Field>
        <Field label="Number">
          <input value={newAddress} onChange={e => setNewAddress(e.target.value)} placeholder="+12025550110" />
        </Field>
      </AddForm>
    </div>
  );
};

const WebhookSection = ({ config }: { config: api.TwilioConfigDto }) => {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const copy = async (url: string, label: string) => {
    const ok = await copyTextToClipboard(url);
    if (ok) toast.info(`${label} URL copied.`);
    else toast.error('Clipboard copy failed.');
  };
  return (
    <div className="border-t border-hair">
      <Row name="Webhook URLs" open={open} onToggle={() => setOpen(!open)}>
        <p className="t-desc">Paste these into each number&apos;s page in the Twilio console. They use your remote access address.</p>
        {config.webhooks && (
          <>
            <WebhookRow label="Texts (Messaging: A message comes in)" url={config.webhooks.sms} onCopy={url => copy(url, 'SMS')} />
            <WebhookRow label="Calls (Voice: A call comes in)" url={config.webhooks.voice} onCopy={url => copy(url, 'Voice')} />
            <WebhookRow label="Call status (Voice: Call status changes)" url={config.webhooks.voiceStatus} onCopy={url => copy(url, 'Voice status')} />
          </>
        )}
      </Row>
      {config.webhookError && <Note kind="warn">{config.webhookError}</Note>}
    </div>
  );
};

const WebhookRow = ({ label, url, onCopy }: { label: string; url: string; onCopy: (u: string) => void }) => (
  <div>
    <div className="t-desc">{label}</div>
    <div className="flex items-center gap-2">
      <code className="well flex-1 min-w-0 px-2 py-1 t-desc break-all">{url}</code>
      <Button small onClick={() => onCopy(url)}>Copy</Button>
    </div>
  </div>
);
