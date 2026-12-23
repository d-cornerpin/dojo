// ── Settings → The Profile tab: the owner profile and the identity files behind it.

import { useState, useEffect, useRef } from 'react';
import * as api from '../../lib/api';
import { useGuardedLoad } from '../../lib/load-guard';
import { Button, Note } from '../ui';

type OwnerMailboxRow = { address: string; provider: 'google' | 'microsoft'; accountId: string };
const PROVIDER_LABEL: Record<OwnerMailboxRow['provider'], string> = { google: 'Google', microsoft: 'Microsoft' };


export const ProfileTab = () => {
  const [userName, setUserName] = useState('');
  const [userProfile, setUserProfile] = useState('');
  const profileNow = useRef(userProfile);   // what the box holds when an await returns, not when it began
  profileNow.current = userProfile;
  const [savingName, setSavingName] = useState(false);
  const [savedName, setSavedName] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [savedProfile, setSavedProfile] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedMeanwhile, setSavedMeanwhile] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  // Both reads go through the shared load guard (lib/load-guard.ts): a failed read is never an empty
  // name or an empty profile, and nothing is offered to save on top of one.
  const nameLoad = useGuardedLoad<string | null>('owner_name', async (key) => {
    const r = await api.getSetting(key);
    return r.ok ? { ok: true as const, data: r.data.value } : r;
  });
  const profileLoad = useGuardedLoad<{ content: string; mailboxes?: OwnerMailboxRow[] }>('USER.md', (file) => api.getIdentity(file));
  const loadingName = nameLoad.status === 'loading';
  const loadingProfile = profileLoad.status === 'loading';
  const mailboxes = profileLoad.data?.mailboxes ?? [];
  const loadedName = nameLoad.data;
  const loadedProfile = profileLoad.data?.content ?? null;
  useEffect(() => { if (nameLoad.status === 'ready') setUserName(loadedName ?? ''); }, [nameLoad.status, loadedName]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (loadedProfile !== null) setUserProfile(loadedProfile); }, [profileLoad.settled]);

  const handleSaveName = async () => {
    if (!nameLoad.canSave('owner_name')) return;
    setSavingName(true);
    setSavedName(false);
    setNameError(null);
    const result = await api.setSetting('owner_name', userName.trim());
    if (result.ok) { setSavedName(true); setTimeout(() => setSavedName(false), 2000); if (profileNow.current === loadedProfile) profileLoad.reload(); }   // the profile's name line follows; an edit in progress is left alone
    else setNameError(result.error || 'Your name was not saved.');
    setSavingName(false);
  };

  const handleSaveProfile = async () => {
    if (!profileLoad.canSave('USER.md') || loadedProfile === null) return;
    setSavingProfile(true);
    setSavedProfile(false);
    setSaveError(null);
    const result = await api.updateIdentity('USER.md', userProfile, loadedProfile);
    if (result.ok) {
      setSavedProfile(true); setTimeout(() => setSavedProfile(false), 2000);
      setSavedMeanwhile(null);
      profileLoad.adopt({ ...(profileLoad.data ?? {}), content: userProfile });
    } else if (typeof result.current === 'string') {
      // The answer carries the text saved meanwhile: the owner's typing stays, the newer text is
      // shown under it, and it becomes the base of the next save.
      setSavedMeanwhile(result.current);
      profileLoad.adopt({ ...(profileLoad.data ?? {}), content: result.current });
      setSaveError('Your profile changed since you loaded it, so it was not saved. The saved text is below and yours is kept; Save again to replace it.');
    } else {
      setSaveError(result.error || 'Could not save.');   // what the owner typed stays; the saved text loads only on request
    }
    setSavingProfile(false);
  };

  const failedBox = (what: string, retry: () => void) => (
    <>
      <Note kind="error" className="mb-3">Could not load {what}, so it can&apos;t be changed right now. Nothing has been changed.</Note>
      <div className="flex items-center gap-2"><Button small onClick={retry}>Retry</Button></div>
    </>
  );

  return (
    <div className="scards">
      <div className="card space-y-3">
        <div className="t-title mb-1.5">Your name</div>
        <div className="t-desc mb-3.5">So your agents know what to call you.</div>
        {loadingName ? (
          <div className="t-desc mt-1.5">Loading...</div>
        ) : nameLoad.status === 'failed' ? (
          failedBox('your name', nameLoad.reload)
        ) : (
          <>
            <input
              type="text"
              value={userName}
              onChange={(e) => setUserName(e.target.value)}
              placeholder="Your name"
            />
            <div className="flex items-center gap-2">
              <Button kind="main" small busy={savingName} onClick={handleSaveName} disabled={savingName || !userName.trim()}>Save</Button>
              {savedName && <span className="badge badge--good">Saved</span>}
            </div>
            {nameError && <Note kind="error" className="mb-3">{nameError}</Note>}
          </>
        )}
      </div>
      <div className="card space-y-3">
        <div className="t-title mb-1.5">Your mailboxes</div>
        <div className="t-desc mb-3.5">
          From the Google and Microsoft accounts you connect as your own, under Channels.
        </div>
        {loadingProfile ? (
          <div className="t-desc mt-1.5">Loading...</div>
        ) : profileLoad.status === 'failed' ? (
          <div className="t-desc mb-3.5">Your mailboxes could not be loaded.</div>
        ) : mailboxes.length === 0 ? (
          <div className="t-desc mb-3.5">None yet. Connect your own Google or Microsoft account and it appears here.</div>
        ) : (
          <ul className="space-y-1">
            {mailboxes.map((m) => (
              <li key={m.accountId} className="flex flex-wrap items-baseline gap-x-2">
                <span className="t-body min-w-0 break-words">{m.address}</span>
                <span className="t-desc">{PROVIDER_LABEL[m.provider]}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="card space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="t-title mb-1.5">About you</div>
            <div className="t-desc mb-3.5">
              What agents with &quot;Knows who you are&quot; on know about you: work, preferences, style.
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {savedProfile && <span className="badge badge--good">Saved</span>}
            {profileLoad.status === 'ready' && (
              <Button kind="main" small busy={savingProfile} onClick={handleSaveProfile}>Save</Button>
            )}
          </div>
        </div>
        {saveError && (
          <Note kind="error" className="mb-3">
            {saveError}{' '}
            {savedMeanwhile === null && (
              <Button small onClick={() => { setSaveError(null); profileLoad.reload(); }}>Load the saved version</Button>
            )}
          </Note>
        )}
        {loadingProfile ? (
          <div className="t-desc mt-1.5">Loading...</div>
        ) : profileLoad.status === 'failed' ? (
          failedBox('your profile', profileLoad.reload)
        ) : (
          <textarea
            value={userProfile}
            onChange={(e) => setUserProfile(e.target.value)}
            rows={12}
            className="w-full resize-y"
          />
        )}
        {savedMeanwhile !== null && (
          <>
            <label className="t-field block mb-1.5">Saved meanwhile</label>
            <textarea readOnly rows={6} className="w-full resize-y" value={savedMeanwhile} />
          </>
        )}
      </div>
    </div>
  );
};
