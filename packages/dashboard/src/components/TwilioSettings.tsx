import { useEffect, useState, useCallback } from 'react';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { usePanelCollapse } from '../hooks/usePanelCollapse';
import { copyTextToClipboard } from '../lib/clipboard';
import { Button, Field, Icon, Note, Row, Select, SwitchRow } from './ui';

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
      <div className="card">
        <div className="flex items-center gap-2">
          <h3 className="t-title mb-1.5">Twilio</h3>
          <span className="badge badge--on">Beta</span>
        </div>
        <p className="t-desc mt-1.5">Loading...</p>
      </div>
    );
  }

  return (
    <div className="card space-y-3">
      <Row name="Twilio" help="Beta" open={!collapsed} onToggle={() => toggle('twilio')} control={config.configured && <span className="badge badge--good">Connected</span>} />

      {collapsed && (
        <div className="space-y-1.5">
          {config.configured ? (
            config.numbers.length > 0 ? (
              config.numbers.map(n => (
                <div key={n.number} className="flex items-center gap-2 t-body text-ink-2">
                  <span className="dot" />
                  <span>{n.number}</span>
                  {n.isDefault && <span className="t-desc">default</span>}
                </div>
              ))
            ) : (
              <p className="t-desc mt-1.5">Connected, no numbers yet</p>
            )
          ) : (
            <p className="t-desc mt-1.5">{config.enabled ? 'On, not connected' : 'Off'}</p>
          )}
        </div>
      )}

      {!collapsed && (
        <p className="t-desc mb-3.5">Texts and phone calls for your agent. Personal accounts only. No call recording.</p>
      )}

      {!collapsed && (
        <SwitchRow name="Enable Twilio" on={config.enabled} onChange={() => void handlePatch({ enabled: !config.enabled })} />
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
              <div className="flex flex-wrap items-center gap-2 t-body text-ink">
                <span>Account SID: <code className="t-desc">{config.accountSid?.slice(0, 12)}...</code></span>
                <Button kind="danger" small busy={disconnecting} onClick={handleDisconnect}>Disconnect</Button>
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
    <p className="t-desc mt-1.5">
      Get both at <a href="https://console.twilio.com" target="_blank" rel="noopener noreferrer" className="link">console.twilio.com</a>. The token is stored encrypted.
    </p>
  </div>
);

const FeatureToggles = ({ config, onPatch }: { config: api.TwilioConfigDto; onPatch: (p: api.TwilioSettingsPatchDto) => void }) => (
  <div className="border-t border-hair pt-3 space-y-2">
    <h4 className="t-label mb-1.5">Features</h4>
    <SwitchRow name="SMS" help="Send and receive texts." on={config.smsEnabled} onChange={v => onPatch({ smsEnabled: v })} />
    <SwitchRow name="Voice calls" help="Make and answer phone calls." on={config.voiceEnabled} onChange={v => onPatch({ voiceEnabled: v })} />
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
    <div className="border-t border-hair pt-3 space-y-2">
      <h4 className="t-label mb-1.5">Phone numbers</h4>
      <p className="t-desc mt-1.5">Add the Twilio numbers you own, like +12025550110.</p>
      {config.numbers.length === 0 && <p className="t-desc mt-1.5">No numbers yet.</p>}
      {config.numbers.length > 0 && (
        <div className="space-y-1">
          {config.numbers.map(n => (
            <div key={n.number} className="round-l well px-3 py-1.5">
              <div className="flex flex-wrap items-center gap-2 t-desc">
                <span className="t-value">{n.number}</span>
                {n.label && <span className="text-ink-2 min-w-0 break-words">· {n.label}</span>}
                {n.isDefault ? (
                  <span className="badge badge--on">default</span>
                ) : (
                  <button type="button" onClick={() => handleSetDefault(n.number)} className="link">make default</button>
                )}
                <span className="flex-1" />
                <Button kind="icon" small tip={`Remove ${n.number}`} onClick={() => handleRemove(n.number)}><Icon name="x" small /></Button>
              </div>
              <SwitchRow name="SMS" label={`SMS on ${n.number}`} on={n.smsEnabled} onChange={(on) => handleToggleSms(n.number, on)} />
              <SwitchRow name="Voice" label={`Voice on ${n.number}`} on={n.voiceEnabled} onChange={(on) => handleToggleVoice(n.number, on)} />
            </div>
          ))}
        </div>
      )}
      <Field label="New number">
        <input value={newNumber} onChange={e => setNewNumber(e.target.value)} placeholder="+12025550110" />
      </Field>
      <Field label="Label (optional)">
        <input value={newLabel} onChange={e => setNewLabel(e.target.value)} placeholder="e.g. main, work" />
      </Field>
      <Button small busy={adding} onClick={handleAdd} disabled={adding || !newNumber.trim()}>Add number</Button>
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
      <h4 className="t-label mb-1.5">Calls</h4>
      <Field label="Unknown callers">
        <Select value={config.voiceUnknownCallerAction} onChange={e => onPatch({ voiceUnknownCallerAction: e.target.value as 'reject' | 'voicemail' | 'agent' })}>
          <option value="reject">Reject the call</option>
          <option value="voicemail">Take a voicemail</option>
          <option value="agent">Connect to agent (anyone can reach your agent)</option>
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

          style={{ width: 96 }}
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

            style={{ height: 'auto' }}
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
    <div className="border-t border-hair pt-3 space-y-2">
      <h4 className="t-label mb-1.5">{kind === 'sms' ? 'People your agent may text' : 'Safe callers'}</h4>
      <p className="t-desc mt-1.5">
        {kind === 'sms'
          ? 'Your agent may text these numbers on its own and auto-reply to them. Others only show as notices.'
          : 'Your agent picks up calls from these numbers. Everyone else follows the unknown-caller setting.'}
      </p>
      {loading && <p className="t-desc mt-1.5">Loading...</p>}
      {!loading && list.length === 0 && <p className="t-desc mt-1.5">Nobody yet.</p>}
      {!loading && list.length > 0 && (
        <div className="space-y-1">
          {list.map(s => (
            <div key={s.address} className="flex flex-wrap items-center gap-2 px-2 py-1.5 round-s well t-desc">
              <span className="min-w-0 break-words">{s.name}</span>
              <span className="t-value text-ink-2">{s.address}</span>
              {s.is_primary && <span className="badge">primary</span>}
              <Button kind="icon" small tip={`Remove ${s.name}`} onClick={() => handleRemove(s.address)} className="ml-auto"><Icon name="x" small /></Button>
            </div>
          ))}
        </div>
      )}
      <Field label="Name">
        <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Their name" />
      </Field>
      <Field label="Number">
        <input value={newAddress} onChange={e => setNewAddress(e.target.value)} placeholder="+12025550110" />
      </Field>
      <Button small onClick={handleAdd} disabled={!newName.trim() || !newAddress.trim()}>Add</Button>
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
    <div className="border-t border-hair pt-3 space-y-2">
      <h4 className="t-label mb-1.5">Webhook URLs</h4>
      <p className="t-desc mt-1.5">Paste these into each number's page in the Twilio console. They use your remote access address.</p>
      {config.webhookError && <Note kind="warn" className="mb-3">{config.webhookError}</Note>}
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
  <div className="t-desc space-y-1">
    <div className="t-desc mt-1.5">{label}</div>
    <div className="flex items-center gap-2">
      <code className="flex-1 min-w-0 px-2 py-1 round-s bg-tint t-desc break-all">{url}</code>
      <Button small onClick={() => onCopy(url)}>Copy</Button>
    </div>
  </div>
);
