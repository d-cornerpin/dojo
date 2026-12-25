// ── Settings → The Profile tab: the owner profile and the identity files behind it.

import { useState, useRef } from 'react';
import * as api from '../../lib/api';
import { useGuardedLoad } from '../../lib/load-guard';
import { useDraft } from '../../hooks/useDraft';
import { Button, Cards, FoldCard, Loading, Note, Saved } from '../ui';

type OwnerMailboxRow = { address: string; provider: 'google' | 'microsoft'; accountId: string };
const PROVIDER_LABEL: Record<OwnerMailboxRow['provider'], string> = { google: 'Google', microsoft: 'Microsoft' };


export const ProfileTab = () => {
  const [nameDraft, setNameDraft] = useDraft<string | undefined>('profile:name', undefined);
  // `base`: the saved text the typing started from, so a save never lands unseen on a newer one.
  const [aboutDraft, setAboutDraft] = useDraft<{ text: string; base: string } | undefined>('profile:about', undefined);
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
  const userName = nameDraft ?? loadedName ?? '';
  const userProfile = aboutDraft?.text ?? loadedProfile ?? '';
  const profileNow = useRef(userProfile);   // what the box holds when an await returns, not when it began
  profileNow.current = userProfile;
  const firstLine = userProfile.split('\n').map((l) => l.replace(/^#+/, '').trim()).find(Boolean);

  const handleSaveName = async () => {
    if (!nameLoad.canSave('owner_name')) return;
    setSavingName(true);
    setSavedName(false);
    setNameError(null);
    const sent = userName;
    const result = await api.setSetting('owner_name', sent.trim());
    if (result.ok) {
      setSavedName(true); setTimeout(() => setSavedName(false), 2000);
      nameLoad.adopt(sent.trim());
      setNameDraft((now) => (now === sent ? undefined : now));
      if (profileNow.current === loadedProfile) profileLoad.reload();   // the profile's name line follows; an edit in progress is left alone
    }
    else setNameError(result.error || 'Your name was not saved.');
    setSavingName(false);
  };

  const handleSaveProfile = async () => {
    if (!profileLoad.canSave('USER.md') || loadedProfile === null) return;
    setSavingProfile(true);
    setSavedProfile(false);
    setSaveError(null);
    const sent = userProfile;
    const base = savedMeanwhile ?? aboutDraft?.base ?? loadedProfile;
    const result = await api.updateIdentity('USER.md', sent, base);
    if (result.ok) {
      setAboutDraft((now) => (now && now.text !== sent ? { text: now.text, base: sent } : undefined));
      setSavedProfile(true); setTimeout(() => setSavedProfile(false), 2000);
      setSavedMeanwhile(null);
      profileLoad.adopt({ ...(profileLoad.data ?? {}), content: sent });
    } else if (typeof result.current === 'string') {
      // The answer carries the text saved meanwhile: the owner's typing stays, the newer text is
      // shown under it, and it becomes the base of the next save.
      setAboutDraft((now) => now ?? { text: sent, base });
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
      <Note kind="error">Could not load {what}, so it can&apos;t be changed right now. Nothing has been changed.</Note>
      <div className="flex items-center gap-2"><Button small onClick={retry}>Retry</Button></div>
    </>
  );

  return (
    <Cards>
      <div className="card space-y-3">
        <div className="t-title">Your name</div>
        {loadingName ? (
          <Loading />
        ) : nameLoad.status === 'failed' ? (
          failedBox('your name', nameLoad.reload)
        ) : (
          <>
            <input
              type="text"
              value={userName}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="Your name"
              aria-label="Your name"
            />
            <div className="flex items-center gap-2">
              <Button small busy={savingName} onClick={handleSaveName} disabled={savingName || !userName.trim()}>Save</Button>
              {savedName && <Saved />}
            </div>
            {nameError && <Note kind="error">{nameError}</Note>}
          </>
        )}
      </div>
      <div className="card space-y-3">
        <div className="t-title">Your mailboxes</div>
        <div className="t-desc">
          From the Google and Microsoft accounts you connect as your own, under Channels.
        </div>
        {loadingProfile ? (
          <Loading />
        ) : profileLoad.status === 'failed' ? (
          <div className="t-desc">Your mailboxes could not be loaded.</div>
        ) : mailboxes.length === 0 ? (
          <div className="t-desc">None yet. Connect your own Google or Microsoft account and it appears here.</div>
        ) : (
          <ul className="space-y-1">
            {mailboxes.map((m) => (
              <li key={`${m.provider}:${m.accountId}`} className="flex flex-wrap items-baseline gap-x-2">
                <span className="t-body min-w-0 break-words">{m.address}</span>
                <span className="t-desc">{PROVIDER_LABEL[m.provider]}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <FoldCard
        name="About you"
        needs={profileLoad.status === 'failed' ? failedBox('your profile', profileLoad.reload) : saveError && (
          <Note kind="error">
            {saveError}{' '}
            {savedMeanwhile === null && (
              <Button small onClick={() => { setSaveError(null); setAboutDraft(undefined); profileLoad.reload(); }}>Load the saved version</Button>
            )}
          </Note>
        )}
        closed={profileLoad.status === 'ready' && <p className="t-desc truncate">{firstLine ?? 'Not written yet'}</p>}
      >
        <div className="space-y-3" data-unsaved={loadedProfile !== null && userProfile !== loadedProfile}>
          <div className="t-desc">
            What agents with &quot;Knows who you are&quot; on know about you: work, preferences, style.
          </div>
          {loadingProfile ? (
            <Loading />
          ) : profileLoad.status === 'ready' && (
            <textarea
              value={userProfile}
              onChange={(e) => {
                const text = e.target.value;
                const base = aboutDraft?.base ?? loadedProfile ?? '';
                setAboutDraft(text === base ? undefined : { text, base });
              }}
              aria-label="About you"
              className="w-full resize-y min-h-[240px]"
            />
          )}
          {savedMeanwhile !== null && (
            <>
              <label className="t-field block">Saved meanwhile</label>
              <textarea readOnly aria-label="Saved meanwhile" className="w-full resize-y" value={savedMeanwhile} />
            </>
          )}
          {profileLoad.status === 'ready' && (
            <div className="flex items-center justify-end gap-2">
              {savedProfile && <Saved />}
              <Button kind="main" small busy={savingProfile} onClick={handleSaveProfile}>Save</Button>
            </div>
          )}
        </div>
      </FoldCard>
    </Cards>
  );
};
