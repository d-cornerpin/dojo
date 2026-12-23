import { useState } from 'react';
import type { LegacyAccess } from '../lib/manifest-edits';
import { Item, Scope, Toggle } from './AccessControls';

// The new-agent form's permission switches, drawn with the Access panel's controls.

interface PermissionsEditorProps {
  state: LegacyAccess;
  onChange: (next: LegacyAccess) => void;
}

const Perm = ({ name, help, risk, on, set, children }: {
  name: string; help?: string; risk?: boolean; on: boolean; set: (v: boolean) => void; children?: React.ReactNode;
}) => (
  <Item name={name} help={help} risk={risk && on} control={<Toggle label={name} on={on} onChange={set} />}>
    {on && children}
  </Item>
);

export const PermissionsEditor = ({ state, onChange }: PermissionsEditorProps) => {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const set = (patch: Partial<LegacyAccess>) => onChange({ ...state, ...patch });
  const on = (key: keyof LegacyAccess) => (v: boolean) => set({ [key]: v });
  const text = (key: 'execDeny' | 'rawAllow' | 'rawDeny', name: string, placeholder: string) => (
    <label className="block">
      <span className="flabel">{name}</span>
      <input className="finput" value={state[key]} placeholder={placeholder} onChange={(e) => set({ [key]: e.target.value })} />
    </label>
  );

  return (
    <div>
      <div className="acx-sub">Your files</div>
      <Perm name="Read your files" on={state.readOn} set={on('readOn')}>
        <Scope id="new-read" allLabel="Anywhere" someLabel="Only these folders" isAll={state.readAll} list={state.readList}
          onAll={on('readAll')} onList={(v) => set({ readList: v })} placeholder="~/Projects/**, ~/Desktop/*" />
      </Perm>
      <Perm name="Change and create files" on={state.writeOn} set={on('writeOn')}>
        <Scope id="new-write" allLabel="Anywhere" someLabel="Only these folders" isAll={state.writeAll} list={state.writeList}
          onAll={on('writeAll')} onList={(v) => set({ writeList: v })} placeholder="~/Projects/**, /tmp/**" />
      </Perm>

      <div className="acx-sub">This Mac</div>
      <Perm name="Run programs on this Mac" help="Run commands on your machine, as you." risk on={state.execOn} set={on('execOn')}>
        <Scope id="new-exec" allLabel="Any command" someLabel="Only these" isAll={state.execAll} list={state.execList}
          onAll={on('execAll')} onList={(v) => set({ execList: v })} placeholder="ls, cat, node, npm, git" />
      </Perm>
      <Perm name="See your screen" help="Takes screenshots." on={state.screenOn} set={on('screenOn')} />
      <Perm name="Move the mouse" on={state.mouseOn} set={on('mouseOn')} />
      <Perm name="Type on the keyboard" on={state.keyboardOn} set={on('keyboardOn')} />
      <Perm name="Automate Mac apps" help="Uses AppleScript." risk on={state.applescriptOn} set={on('applescriptOn')} />

      <div className="acx-sub">The web</div>
      <Perm name="Search the web" on={state.searchOn} set={on('searchOn')} />
      <Perm name="Open web pages" help="Reads pages in a hidden browser." on={state.browseOn} set={on('browseOn')}>
        <Scope id="new-domains" allLabel="Any website" someLabel="Only these" isAll={state.domainsAll} list={state.domainsList}
          onAll={on('domainsAll')} onList={(v) => set({ domainsList: v })} placeholder="github.com, docs.python.org" />
      </Perm>

      <div className="acx-sub">Other agents and you</div>
      <Perm name="Create helper agents" on={state.spawnOn} set={on('spawnOn')} />
      <Perm name="Set what other agents may do" help="For agents it creates or manages." on={state.assignOn} set={on('assignOn')} />
      <Perm name="Knows who you are" help="Shares your profile (About You) with it." on={state.shareProfile} set={on('shareProfile')} />

      <div className="acx-adv">
        <button type="button" className="acx-adv__toggle" aria-expanded={showAdvanced} onClick={() => setShowAdvanced(!showAdvanced)}>
          {showAdvanced ? '▾' : '▸'} Advanced
        </button>
        {showAdvanced && (
          <div className="acx-adv__body space-y-3">
            {text('execDeny', 'Commands it may never run', 'rm -rf *, sudo *')}
            <p className="fhelp">Every agent but the main one is always refused rm -rf / and chmod 777; sudo only when it holds saved logins and its commands allow it.</p>
            {text('rawAllow', 'Tools it may use, by name', 'empty = all')}
            {text('rawDeny', 'Tools it may never use, by name', 'spawn_agent, kill_agent')}
          </div>
        )}
      </div>
    </div>
  );
};
