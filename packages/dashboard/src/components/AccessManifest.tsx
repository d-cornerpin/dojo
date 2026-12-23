// The permission switches inside the Access panel. Its one save writes them (lib/manifest-edits.ts).
// `editable` is false for the dojo's built-in agents, who get `note` instead of the switches.

import { useState } from 'react';
import { programsAreEmpty, type LegacyAccess } from '../lib/manifest-edits';
import { Item, Scope, Toggle } from './AccessControls';

interface Props {
  state: LegacyAccess;
  onChange: (next: LegacyAccess) => void;
  /** False for the platform's own agents, whose manifest the dojo sets. */
  editable: boolean;
  /** What to say instead, when it is not editable. */
  note: string;
}

const Locked = ({ note }: { note: string }) => (
  <div className="note--warn" style={{ marginBottom: 0 }}>
    {note}
  </div>
);

/** One switch over one boolean of the state. */
const Flag = ({ name, help, risk, on, set, children }: {
  name: string; help?: string; risk?: boolean; on: boolean; set: (v: boolean) => void; children?: React.ReactNode;
}) => (
  <Item name={name} help={help} risk={risk} control={<Toggle label={name} on={on} onChange={set} />}>
    {on && children}
  </Item>
);

export const ReachManifestItems = ({ state, onChange, editable, note }: Props) => {
  if (!editable) return <Locked note={note} />;
  const edit = (patch: Partial<LegacyAccess>) => onChange({ ...state, ...patch });
  return (
    <>
      <Flag
        name="Search the web"
        on={state.searchOn}
        set={(v) => edit({ searchOn: v })}
      />
      <Flag
        name="Open web pages"
        help="Reads pages in a hidden browser."
        on={state.browseOn}
        set={(v) => edit(v && !state.domainsAll && !state.domainsList.trim() ? { browseOn: v, domainsAll: true } : { browseOn: v })}
      >
        <Scope
          id="acx-domains"
          allLabel="Any website"
          someLabel="Only these"
          isAll={state.domainsAll}
          list={state.domainsList}
          onAll={(v) => edit({ domainsAll: v })}
          onList={(v) => edit({ domainsList: v })}
          placeholder="github.com, docs.python.org"
        />
      </Flag>
      <Flag
        name="Run programs on this Mac"
        help="Run commands on your machine, as you."
        risk
        on={state.execOn}
        set={(v) => edit({ execOn: v })}
      >
        <Scope
          id="acx-exec"
          allLabel="Any command"
          someLabel="Only these"
          isAll={state.execAll}
          list={state.execList}
          onAll={(v) => edit({ execAll: v })}
          onList={(v) => edit({ execList: v })}
          placeholder="ls, cat, node, npm, git"
        />
        {programsAreEmpty(state) && (
          <div className="fhelp">No commands listed yet, so this grants nothing until you name some.</div>
        )}
      </Flag>
    </>
  );
};

export const KnowsManifestItem = ({ state, onChange, editable }: Props) => {
  // Its own sentence: the techniques in this row stay editable.
  if (!editable) {
    return (
      <div className="fhelp">
        The dojo sets whether this agent knows who you are. It does{state.shareProfile ? '' : ' not'}.
      </div>
    );
  }
  return (
    <Flag
      name="Knows who you are"
      help="Shares your profile (About You) with it."
      on={state.shareProfile}
      set={(v) => onChange({ ...state, shareProfile: v })}
    />
  );
};

export const ManageManifestItems = ({ state, onChange, editable, note }: Props) => {
  const [advanced, setAdvanced] = useState(false);
  if (!editable) return <Locked note={note} />;
  const edit = (patch: Partial<LegacyAccess>) => onChange({ ...state, ...patch });
  return (
    <>
      <div className="acx-sub">Your files</div>
      <Flag name="Read your files" on={state.readOn} set={(v) => edit({ readOn: v })}>
        <Scope
          id="acx-read" allLabel="Anywhere" someLabel="Only these folders"
          isAll={state.readAll} list={state.readList}
          onAll={(v) => edit({ readAll: v })} onList={(v) => edit({ readList: v })}
          placeholder="~/Projects/**, ~/Desktop/*"
        />
      </Flag>
      <Flag name="Change and create files" on={state.writeOn} set={(v) => edit({ writeOn: v })}>
        <Scope
          id="acx-write" allLabel="Anywhere" someLabel="Only these folders"
          isAll={state.writeAll} list={state.writeList}
          onAll={(v) => edit({ writeAll: v })} onList={(v) => edit({ writeList: v })}
          placeholder="~/Projects/**, /tmp/**"
        />
      </Flag>

      <div className="acx-sub">This Mac</div>
      <Flag name="See your screen" help="Takes screenshots." on={state.screenOn} set={(v) => edit({ screenOn: v })} />
      <Flag name="Move the mouse" on={state.mouseOn} set={(v) => edit({ mouseOn: v })} />
      <Flag name="Type on the keyboard" on={state.keyboardOn} set={(v) => edit({ keyboardOn: v })} />
      <Flag name="Automate Mac apps" help="Uses AppleScript." risk on={state.applescriptOn} set={(v) => edit({ applescriptOn: v })} />

      <div className="acx-sub">Other agents</div>
      <Flag name="Create helper agents" on={state.spawnOn} set={(v) => edit({ spawnOn: v })} />
      <Flag
        name="Set what other agents may do"
        help="For agents it creates or manages."
        risk
        on={state.assignOn}
        set={(v) => edit({ assignOn: v })}
      />

      <div className="acx-adv">
        <button type="button" className="acx-adv__toggle" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
          {advanced ? '▾' : '▸'} Advanced
        </button>
        {advanced && (
          <div className="acx-adv__body">
            <Item
              name="Commands it may never run"
              help="On top of the dojo's block list."
              control={(
                <input
                  className="finput acx-list" aria-label="Commands it may never run"
                  value={state.execDeny} placeholder="rm -rf *, sudo *"
                  onChange={(e) => edit({ execDeny: e.target.value })}
                />
              )}
            />
            <Item
              name="Tools it may use, by name"
              help="Empty means all its groups allow."
              control={(
                <input
                  className="finput acx-list" aria-label="Tools it may use, by name"
                  value={state.rawAllow} placeholder="empty = all"
                  onChange={(e) => edit({ rawAllow: e.target.value })}
                />
              )}
            />
            <Item
              name="Tools it may never use, by name"
              help="Blocked whatever else is granted."
              control={(
                <input
                  className="finput acx-list" aria-label="Tools it may never use, by name"
                  value={state.rawDeny} placeholder="spawn_agent, kill_agent"
                  onChange={(e) => edit({ rawDeny: e.target.value })}
                />
              )}
            />
          </div>
        )}
      </div>
    </>
  );
};

