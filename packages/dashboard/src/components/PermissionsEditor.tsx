import { useState } from 'react';
import { openPages, type LegacyAccess } from '../lib/manifest-edits';
import { Scope } from './AccessControls';
import { Field, Row, SwitchRow } from './ui';

// The new-agent form's permission switches, drawn with the Access panel's controls.

interface PermissionsEditorProps {
  state: LegacyAccess;
  onChange: (next: LegacyAccess) => void;
}

export const PermissionsEditor = ({ state, onChange }: PermissionsEditorProps) => {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const set = (patch: Partial<LegacyAccess>) => onChange({ ...state, ...patch });
  const on = (key: keyof LegacyAccess) => (v: boolean) => set({ [key]: v });
  const text = (key: 'execDeny' | 'rawAllow' | 'rawDeny', name: string, placeholder: string) => (
    <Field label={name}>
      <input value={state[key]} placeholder={placeholder} onChange={(e) => set({ [key]: e.target.value })} />
    </Field>
  );

  return (
    <div>
      <div className="t-label mt-4 mb-1">Your files</div>
      <SwitchRow name="Read your files" on={state.readOn} onChange={on('readOn')}>
        <Scope id="new-read" allLabel="Anywhere" someLabel="Only these folders" isAll={state.readAll} list={state.readList}
          onAll={on('readAll')} onList={(v) => set({ readList: v })} placeholder="~/Projects/**, ~/Desktop/*" />
      </SwitchRow>
      <SwitchRow name="Change and create files" on={state.writeOn} onChange={on('writeOn')}>
        <Scope id="new-write" allLabel="Anywhere" someLabel="Only these folders" isAll={state.writeAll} list={state.writeList}
          onAll={on('writeAll')} onList={(v) => set({ writeList: v })} placeholder="~/Projects/**, /tmp/**" />
      </SwitchRow>

      <div className="t-label mt-4 mb-1">This Mac</div>
      <SwitchRow name="Run programs on this Mac" help="Run commands on your machine, as you." risk on={state.execOn} onChange={on('execOn')}>
        <Scope id="new-exec" allLabel="Any command" someLabel="Only these" isAll={state.execAll} list={state.execList}
          onAll={on('execAll')} onList={(v) => set({ execList: v })} placeholder="ls, cat, node, npm, git" />
      </SwitchRow>
      <SwitchRow name="See your screen" help="Takes screenshots." on={state.screenOn} onChange={on('screenOn')} />
      <SwitchRow name="Move the mouse" on={state.mouseOn} onChange={on('mouseOn')} />
      <SwitchRow name="Type on the keyboard" on={state.keyboardOn} onChange={on('keyboardOn')} />
      <SwitchRow name="Automate Mac apps" help="Uses AppleScript." risk on={state.applescriptOn} onChange={on('applescriptOn')} />

      <div className="t-label mt-4 mb-1">The web</div>
      <SwitchRow name="Search the web" on={state.searchOn} onChange={on('searchOn')} />
      <SwitchRow name="Open web pages" help="Reads pages in a hidden browser." on={state.browseOn} onChange={(v) => onChange(openPages(state, v))}>
        <Scope id="new-domains" allLabel="Any website" someLabel="Only these" isAll={state.domainsAll} list={state.domainsList}
          onAll={on('domainsAll')} onList={(v) => set({ domainsList: v })} placeholder="github.com, docs.python.org" />
      </SwitchRow>

      <div className="t-label mt-4 mb-1">Other agents and you</div>
      <SwitchRow name="Create helper agents" on={state.spawnOn} onChange={on('spawnOn')} />
      <SwitchRow name="Set what other agents may do" help="For agents it creates or manages." on={state.assignOn} onChange={on('assignOn')} />
      <SwitchRow name="Knows who you are" help="Shares your profile (About You) with it." on={state.shareProfile} onChange={on('shareProfile')} />

      <Row name="Advanced" open={showAdvanced} onToggle={() => setShowAdvanced(!showAdvanced)}>
            {text('execDeny', 'Commands it may never run', 'rm -rf *, sudo *')}
            <p className="t-desc mt-1.5">Every agent but the main one is always refused rm -rf / and chmod 777; sudo only when it holds saved logins and its commands allow it.</p>
            {text('rawAllow', 'Tools it may use, by name', 'empty = all')}
            {text('rawDeny', 'Tools it may never use, by name', 'spawn_agent, kill_agent')}
          </Row>
    </div>
  );
};
