// The permission switches inside the Access panel. Its one save writes them (lib/manifest-edits.ts).
// `editable` is false for the dojo's built-in agents, who get `note` instead of the switches.

import { useState } from 'react';
import { programsAreEmpty, type LegacyAccess } from '../lib/manifest-edits';
import { Scope } from './AccessControls';
import { Note, Row, SwitchRow } from './ui';

interface Props {
  state: LegacyAccess;
  onChange: (next: LegacyAccess) => void;
  /** False for the platform's own agents, whose manifest the dojo sets. */
  editable: boolean;
  /** What to say instead, when it is not editable. */
  note: string;
}

const Locked = ({ note }: { note: string }) => (
  <Note kind="warn" className="mb-3">
    {note}
  </Note>
);

export const ReachManifestItems = ({ state, onChange, editable, note }: Props) => {
  if (!editable) return <Locked note={note} />;
  const edit = (patch: Partial<LegacyAccess>) => onChange({ ...state, ...patch });
  return (
    <>
      <SwitchRow
        name="Search the web"
        on={state.searchOn}
        onChange={(v) => edit({ searchOn: v })}
      />
      <SwitchRow
        name="Open web pages"
        help="Reads pages in a hidden browser."
        on={state.browseOn}
        onChange={(v) => edit(v && !state.domainsAll && !state.domainsList.trim() ? { browseOn: v, domainsAll: true } : { browseOn: v })}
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
      </SwitchRow>
      <SwitchRow
        name="Run programs on this Mac"
        help="Run commands on your machine, as you."
        risk
        on={state.execOn}
        onChange={(v) => edit({ execOn: v })}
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
          <div className="t-desc mt-1.5">No commands listed yet, so this grants nothing until you name some.</div>
        )}
      </SwitchRow>
    </>
  );
};

export const KnowsManifestItem = ({ state, onChange, editable }: Props) => {
  // Its own sentence: the techniques in this row stay editable.
  if (!editable) {
    return (
      <div className="t-desc mt-1.5">
        The dojo sets whether this agent knows who you are. It does{state.shareProfile ? '' : ' not'}.
      </div>
    );
  }
  return (
    <SwitchRow
      name="Knows who you are"
      help="Shares your profile (About You) with it."
      on={state.shareProfile}
      onChange={(v) => onChange({ ...state, shareProfile: v })}
    />
  );
};

export const ManageManifestItems = ({ state, onChange, editable, note }: Props) => {
  const [advanced, setAdvanced] = useState(false);
  if (!editable) return <Locked note={note} />;
  const edit = (patch: Partial<LegacyAccess>) => onChange({ ...state, ...patch });
  return (
    <>
      <div className="t-label mt-4 mb-1">Your files</div>
      <SwitchRow name="Read your files" on={state.readOn} onChange={(v) => edit({ readOn: v })}>
        <Scope
          id="acx-read" allLabel="Anywhere" someLabel="Only these folders"
          isAll={state.readAll} list={state.readList}
          onAll={(v) => edit({ readAll: v })} onList={(v) => edit({ readList: v })}
          placeholder="~/Projects/**, ~/Desktop/*"
        />
      </SwitchRow>
      <SwitchRow name="Change and create files" on={state.writeOn} onChange={(v) => edit({ writeOn: v })}>
        <Scope
          id="acx-write" allLabel="Anywhere" someLabel="Only these folders"
          isAll={state.writeAll} list={state.writeList}
          onAll={(v) => edit({ writeAll: v })} onList={(v) => edit({ writeList: v })}
          placeholder="~/Projects/**, /tmp/**"
        />
      </SwitchRow>

      <div className="t-label mt-4 mb-1">This Mac</div>
      <SwitchRow name="See your screen" help="Takes screenshots." on={state.screenOn} onChange={(v) => edit({ screenOn: v })} />
      <SwitchRow name="Move the mouse" on={state.mouseOn} onChange={(v) => edit({ mouseOn: v })} />
      <SwitchRow name="Type on the keyboard" on={state.keyboardOn} onChange={(v) => edit({ keyboardOn: v })} />
      <SwitchRow name="Automate Mac apps" help="Uses AppleScript." risk on={state.applescriptOn} onChange={(v) => edit({ applescriptOn: v })} />

      <div className="t-label mt-4 mb-1">Other agents</div>
      <SwitchRow name="Create helper agents" on={state.spawnOn} onChange={(v) => edit({ spawnOn: v })} />
      <SwitchRow
        name="Set what other agents may do"
        help="For agents it creates or manages."
        risk
        on={state.assignOn}
        onChange={(v) => edit({ assignOn: v })}
      />

      <Row name="Advanced" open={advanced} onToggle={() => setAdvanced(!advanced)}>
            <Row
              name="Commands it may never run"
              help="On top of the dojo's block list."
              control={(
                <input
                  className="max-w-[45%] sm:max-w-[260px]" aria-label="Commands it may never run"
                  value={state.execDeny} placeholder="rm -rf *, sudo *"
                  onChange={(e) => edit({ execDeny: e.target.value })}
                />
              )}
            />
            <Row
              name="Tools it may use, by name"
              help="Empty means all its groups allow."
              control={(
                <input
                  className="max-w-[45%] sm:max-w-[260px]" aria-label="Tools it may use, by name"
                  value={state.rawAllow} placeholder="empty = all"
                  onChange={(e) => edit({ rawAllow: e.target.value })}
                />
              )}
            />
            <Row
              name="Tools it may never use, by name"
              help="Blocked whatever else is granted."
              control={(
                <input
                  className="max-w-[45%] sm:max-w-[260px]" aria-label="Tools it may never use, by name"
                  value={state.rawDeny} placeholder="spawn_agent, kill_agent"
                  onChange={(e) => edit({ rawDeny: e.target.value })}
                />
              )}
            />
          </Row>
    </>
  );
};

