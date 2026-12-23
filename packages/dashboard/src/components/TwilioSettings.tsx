import { useEffect, useState, useCallback } from 'react';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { CollapseToggle, usePanelCollapse } from './CollapseToggle';
import { copyTextToClipboard } from '../lib/clipboard';

// Settings > Channels: the Twilio card (connect with a SID and token, then features, numbers, safe lists, webhooks).

export const TwilioSettings = () => {
  const toast = useToast();
  const [config, setConfig] = useState<api.TwilioConfigDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [sid, setSid] = useState('');
  const [token, setToken] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const { isCollapsed, toggle } = usePanelCollapse('channels.collapse.twilio', true);
  const collapsed = isCollapsed('twilio');

  const load = useCallback(async () => {
    setLoading(true);
    const r = await api.getTwilioConfigApi();
    if (r.ok) setConfig(r.data);
    setLoading(false);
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
    if (!confirm('Disconnect Twilio? The Auth Token is erased and texts and calls stop. Numbers and safe lists are kept.')) return;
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

  if (loading || !config) {
    return (
      <div className="tile">
        <div className="flex items-center gap-2">
          <h3 className="scard__title">Twilio</h3>
          <span className="badge badge--sensei">Beta</span>
        </div>
        <p className="fhelp">Loading...</p>
      </div>
    );
  }

  return (
    <div className="tile space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="scard__title">Twilio</h3>
          <span className="badge badge--sensei">Beta</span>
        </div>
        <div className="flex items-center gap-2">
          {config.configured && <span className="pill pill--ok"><i className="dot" />Connected</span>}
          <CollapseToggle collapsed={collapsed} onClick={() => toggle('twilio')} label="Twilio" />
        </div>
      </div>

      {collapsed && (
        <div className="space-y-1.5">
          {config.configured ? (
            config.numbers.length > 0 ? (
              config.numbers.map(n => (
                <div key={n.number} className="flex items-center gap-2 text-sm text-ui/70">
                  <span className="w-1.5 h-1.5 rounded-full bg-cp-teal shrink-0" />
                  <span>{n.number}</span>
                  {n.isDefault && <span className="fhelp">default</span>}
                </div>
              ))
            ) : (
              <p className="fhelp">Connected, no numbers yet</p>
            )
          ) : (
            <p className="fhelp">{config.enabled ? 'On, not connected' : 'Off'}</p>
          )}
        </div>
      )}

      {!collapsed && (
        <p className="scard__desc">Texts and phone calls for your agent. Personal accounts only. No call recording.</p>
      )}

      {!collapsed && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-ui">Enable Twilio</span>
          <button
            type="button"
            role="switch"
            aria-checked={config.enabled}
            aria-label="Enable Twilio"
            onClick={() => void handlePatch({ enabled: !config.enabled })}
            className={`switch ${config.enabled ? 'is-on' : ''}`}
          />
        </div>
      )}

      {!collapsed && config.enabled && (
        <>
          {!config.configured && (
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

          {config.configured && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm text-ui">
                <span>Account SID: <code className="text-xs">{config.accountSid?.slice(0, 12)}...</code></span>
                <button type="button" onClick={handleDisconnect} disabled={disconnecting} className="btn btn--sm btn--danger">
                  {disconnecting ? 'Disconnecting...' : 'Disconnect'}
                </button>
              </div>

              <FeatureToggles config={config} onPatch={handlePatch} />
              <NumbersSection config={config} reload={load} />
              <VoiceSettingsSection config={config} onPatch={handlePatch} />
              <SafeSenderSection kind="sms" />
              <SafeSenderSection kind="voice" />
              <WebhookSection config={config} />
            </>
          )}
        </>
      )}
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
    <FieldRow label="Account SID">
      <input
        value={sid}
        onChange={e => onChangeSid(e.target.value)}
        placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
        className="finput"
        autoComplete="off"
      />
    </FieldRow>
    <FieldRow label="Auth Token">
      <input
        type="password"
        value={token}
        onChange={e => onChangeToken(e.target.value)}
        placeholder="••••••••"
        className="finput"
        autoComplete="new-password"
      />
    </FieldRow>
    <div className="srow">
      <button type="button" onClick={onTest} disabled={testing || !sid.trim() || !token.trim()} className="btn btn--sm">
        {testing ? 'Testing...' : 'Test'}
      </button>
      <button type="button" onClick={onConnect} disabled={saving || !sid.trim() || !token.trim()} className="btn btn--primary btn--sm">
        {saving ? 'Connecting...' : 'Connect'}
      </button>
    </div>
    <p className="fhelp">
      Get both at <a href="https://console.twilio.com" target="_blank" rel="noopener noreferrer" className="link">console.twilio.com</a>. The token is stored encrypted.
    </p>
  </div>
);

const FeatureToggles = ({ config, onPatch }: { config: api.TwilioConfigDto; onPatch: (p: api.TwilioSettingsPatchDto) => void }) => (
  <div className="border-t border-ui/[0.06] pt-3 space-y-2">
    <h4 className="flabel">Features</h4>
    <ToggleRow
      label="SMS"
      hint="Send and receive texts."
      checked={config.smsEnabled}
      onChange={v => onPatch({ smsEnabled: v })}
    />
    <ToggleRow
      label="Voice calls"
      hint="Make and answer phone calls."
      checked={config.voiceEnabled}
      onChange={v => onPatch({ voiceEnabled: v })}
    />
  </div>
);

const NumbersSection = ({ config, reload }: { config: api.TwilioConfigDto; reload: () => Promise<void> }) => {
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [newNumber, setNewNumber] = useState('');
  const [newLabel, setNewLabel] = useState('');

  const handleAdd = async () => {
    if (!newNumber.trim()) return;
    setAdding(true);
    const r = await api.upsertTwilioNumberApi(newNumber.trim(), {
      label: newLabel.trim() || null,
      is_default: config.numbers.length === 0,
    });
    setAdding(false);
    if (!r.ok) { toast.error(`Add failed: ${r.error}`); return; }
    setNewNumber(''); setNewLabel('');
    void reload();
  };

  const handleRemove = async (number: string) => {
    if (!confirm(`Remove ${number}?`)) return;
    const r = await api.removeTwilioNumberApi(number);
    if (!r.ok) { toast.error(`Remove failed: ${r.error}`); return; }
    void reload();
  };

  const handleSetDefault = async (number: string) => {
    const r = await api.upsertTwilioNumberApi(number, { is_default: true });
    if (!r.ok) { toast.error(`Save failed: ${r.error}`); return; }
    void reload();
  };

  const handleToggleSms = async (number: string, smsEnabled: boolean) => {
    const r = await api.upsertTwilioNumberApi(number, { sms_enabled: smsEnabled });
    if (!r.ok) { toast.error(`Save failed: ${r.error}`); return; }
    void reload();
  };

  const handleToggleVoice = async (number: string, voiceEnabled: boolean) => {
    const r = await api.upsertTwilioNumberApi(number, { voice_enabled: voiceEnabled });
    if (!r.ok) { toast.error(`Save failed: ${r.error}`); return; }
    void reload();
  };

  return (
    <div className="border-t border-ui/[0.06] pt-3 space-y-2">
      <h4 className="flabel">Phone numbers</h4>
      <p className="fhelp">Add the Twilio numbers you own, like +12025550110.</p>
      {config.numbers.length === 0 && <p className="fhelp">No numbers yet.</p>}
      {config.numbers.length > 0 && (
        <div className="space-y-1">
          {config.numbers.map(n => (
            <div key={n.number} className="flex flex-wrap items-center gap-2 px-2 py-1.5 rounded glass-nested text-xs">
              <span className="font-mono">{n.number}</span>
              {n.label && <span className="text-ui/70 min-w-0 break-words">· {n.label}</span>}
              {n.isDefault ? (
                <span className="badge badge--sensei">default</span>
              ) : (
                <button type="button" onClick={() => handleSetDefault(n.number)} className="link">make default</button>
              )}
              <label className="ml-auto flex items-center gap-1 fhelp">
                <input type="checkbox" checked={n.smsEnabled} onChange={e => handleToggleSms(n.number, e.target.checked)} />
                SMS
              </label>
              <label className="flex items-center gap-1 fhelp">
                <input type="checkbox" checked={n.voiceEnabled} onChange={e => handleToggleVoice(n.number, e.target.checked)} />
                Voice
              </label>
              <button type="button" onClick={() => handleRemove(n.number)} aria-label={`Remove ${n.number}`} className="btn btn--sm btn--danger">×</button>
            </div>
          ))}
        </div>
      )}
      <FieldRow label="New number">
        <input value={newNumber} onChange={e => setNewNumber(e.target.value)} placeholder="+12025550110" className="finput" />
      </FieldRow>
      <FieldRow label="Label (optional)">
        <input value={newLabel} onChange={e => setNewLabel(e.target.value)} placeholder="e.g. main, work" className="finput" />
      </FieldRow>
      <button type="button" onClick={handleAdd} disabled={adding || !newNumber.trim()} className="btn btn--sm">
        {adding ? 'Adding...' : 'Add number'}
      </button>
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
    <div className="border-t border-ui/[0.06] pt-3 space-y-2">
      <h4 className="flabel">Calls</h4>
      <FieldRow label="Unknown callers">
        <select
          value={config.voiceUnknownCallerAction}
          onChange={e => onPatch({ voiceUnknownCallerAction: e.target.value as 'reject' | 'voicemail' | 'agent' })}
          className="finput field--select"
        >
          <option value="reject">Reject the call</option>
          <option value="voicemail">Take a voicemail</option>
          <option value="agent">Connect to agent (anyone can reach your agent)</option>
        </select>
      </FieldRow>
      <FieldRow label="Max call duration (minutes)">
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
          className="finput"
          style={{ width: 96 }}
        />
      </FieldRow>
      {config.voiceUnknownCallerAction === 'voicemail' && (
        <FieldRow label="Voicemail greeting">
          <textarea
            value={greeting}
            onChange={e => setGreeting(e.target.value)}
            onBlur={() => {
              if (greeting !== config.voiceVoicemailGreeting) void onPatch({ voiceVoicemailGreeting: greeting });
            }}
            rows={3}
            className="finput"
            style={{ height: 'auto' }}
          />
        </FieldRow>
      )}
    </div>
  );
};

const SafeSenderSection = ({ kind }: { kind: 'sms' | 'voice' }) => {
  const toast = useToast();
  const [list, setList] = useState<api.TwilioSafeSenderDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState('');
  const [newAddress, setNewAddress] = useState('');

  const reload = useCallback(async () => {
    setLoading(true);
    const r = kind === 'sms' ? await api.listTwilioSmsSafeSendersApi() : await api.listTwilioVoiceSafeCallersApi();
    if (r.ok) setList(r.data);
    setLoading(false);
  }, [kind]);

  useEffect(() => { void reload(); }, [reload]);

  const handleAdd = async () => {
    if (!newName.trim() || !newAddress.trim()) return;
    const r = kind === 'sms'
      ? await api.addTwilioSmsSafeSenderApi({ name: newName.trim(), address: newAddress.trim() })
      : await api.addTwilioVoiceSafeCallerApi({ name: newName.trim(), address: newAddress.trim() });
    if (!r.ok) { toast.error(`Add failed: ${r.error}`); return; }
    if (!r.data.added) toast.info('Already on the list.');
    setNewName(''); setNewAddress('');
    void reload();
  };

  const handleRemove = async (address: string) => {
    const r = kind === 'sms' ? await api.removeTwilioSmsSafeSenderApi(address) : await api.removeTwilioVoiceSafeCallerApi(address);
    if (!r.ok) { toast.error(`Remove failed: ${r.error}`); return; }
    void reload();
  };

  return (
    <div className="border-t border-ui/[0.06] pt-3 space-y-2">
      <h4 className="flabel">{kind === 'sms' ? 'People your agent may text' : 'Safe callers'}</h4>
      <p className="fhelp">
        {kind === 'sms'
          ? 'Your agent may text these numbers on its own and auto-reply to them. Others only show as notices.'
          : 'Your agent picks up calls from these numbers. Everyone else follows the unknown-caller setting.'}
      </p>
      {loading && <p className="fhelp">Loading...</p>}
      {!loading && list.length === 0 && <p className="fhelp">Nobody yet.</p>}
      {!loading && list.length > 0 && (
        <div className="space-y-1">
          {list.map(s => (
            <div key={s.address} className="flex flex-wrap items-center gap-2 px-2 py-1.5 rounded glass-nested text-xs">
              <span className="min-w-0 break-words">{s.name}</span>
              <span className="font-mono text-ui/70">{s.address}</span>
              {s.is_primary && <span className="badge badge--ronin">primary</span>}
              <button type="button" onClick={() => handleRemove(s.address)} aria-label={`Remove ${s.name}`} className="btn btn--sm btn--danger ml-auto">×</button>
            </div>
          ))}
        </div>
      )}
      <FieldRow label="Name">
        <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Their name" className="finput" />
      </FieldRow>
      <FieldRow label="Number">
        <input value={newAddress} onChange={e => setNewAddress(e.target.value)} placeholder="+12025550110" className="finput" />
      </FieldRow>
      <button type="button" onClick={handleAdd} disabled={!newName.trim() || !newAddress.trim()} className="btn btn--sm">Add</button>
    </div>
  );
};

const WebhookSection = ({ config }: { config: api.TwilioConfigDto }) => {
  const toast = useToast();
  const copy = async (url: string, label: string) => {
    const ok = await copyTextToClipboard(url);
    if (ok) toast.info(`${label} URL copied.`);
    else toast.error('Clipboard copy failed.');
  };
  return (
    <div className="border-t border-ui/[0.06] pt-3 space-y-2">
      <h4 className="flabel">Webhook URLs</h4>
      <p className="fhelp">Paste these into each number's page in the Twilio console. They use your remote access address.</p>
      {config.webhookError && <p className="note--warn">{config.webhookError}</p>}
      {config.webhooks && (
        <div className="space-y-1.5">
          <WebhookRow label="Texts (Messaging: A message comes in)" url={config.webhooks.sms} onCopy={url => copy(url, 'SMS')} />
          <WebhookRow label="Calls (Voice: A call comes in)" url={config.webhooks.voice} onCopy={url => copy(url, 'Voice')} />
          <WebhookRow label="Call status (Voice: Call status changes)" url={config.webhooks.voiceStatus} onCopy={url => copy(url, 'Voice status')} />
        </div>
      )}
    </div>
  );
};

const WebhookRow = ({ label, url, onCopy }: { label: string; url: string; onCopy: (u: string) => void }) => (
  <div className="text-xs space-y-1">
    <div className="fhelp">{label}</div>
    <div className="flex items-center gap-2">
      <code className="flex-1 min-w-0 px-2 py-1 rounded bg-ui/[0.04] text-[10px] font-mono break-all">{url}</code>
      <button type="button" onClick={() => onCopy(url)} className="btn btn--sm">Copy</button>
    </div>
  </div>
);

const ToggleRow = ({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => (
  <label className={`flex items-start gap-3 ${disabled ? 'opacity-50' : ''}`}>
    <input
      type="checkbox"
      checked={checked}
      onChange={e => onChange(e.target.checked)}
      disabled={disabled}
      className="mt-0.5 shrink-0"
    />
    <div className="flex-1 min-w-0">
      <div className="text-xs text-ui">{label}</div>
      {hint && <div className="fhelp">{hint}</div>}
    </div>
  </label>
);

const FieldRow = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="block">
    <span className="flabel">{label}</span>
    {children}
  </label>
);
