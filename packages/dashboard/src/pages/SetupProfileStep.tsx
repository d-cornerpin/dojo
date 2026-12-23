// Setup wizard step: the owner's name and the "about you" note. It only reports itself saved
// (and so only opens Next) when the server actually stored them.

import { useState, useEffect } from 'react';
import * as api from '../lib/api';

// The one "could not load" state for a wizard step (lib/load-guard.ts says why): a step whose saved
// settings could not be read shows this, and no Save, so it cannot write defaults over the real ones.
export const StepLoadFailed = ({ onRetry }: { onRetry: () => void }) => (
  <div className="note--bad" role="alert">
    Could not load your saved settings for this step, so it can&apos;t be changed right now. Nothing has been changed.{' '}
    <button type="button" className="btn btn--sm" onClick={onRetry}>Retry</button>
  </div>
);

export const YourProfileStep = ({ onReady }: { onReady?: (ready: boolean) => void }) => {
  const [userName, setUserName] = useState('');
  const [aboutYou, setAboutYou] = useState('');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

  useEffect(() => { onReady?.(saved); }, [saved, onReady]);

  // Hydrate from existing config so re-running the wizard shows what's already
  // set up instead of forcing re-entry. If it's already configured the step
  // starts "saved" (gate satisfied), so you can step through without changing
  // anything on the server.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [nameRes, idRes] = await Promise.all([
        api.getSetting('owner_name'),
        api.getIdentity('USER.md'),
      ]);
      if (cancelled) return;
      // A failed read of the saved settings is not "nothing saved": nothing here may be saved from it.
      if (!(nameRes.ok && idRes.ok)) { setLoadFailed(true); return; }
      setLoadFailed(false);
      const name = nameRes.ok ? (nameRes.data.value ?? '') : '';
      const about = idRes.ok ? (idRes.data.content ?? '') : '';
      if (name) setUserName(name);
      if (about) setAboutYou(about);
      if (name && about.trim()) setSaved(true);
    })();
    return () => { cancelled = true; };
  }, [loadTry]);

  const handleSave = async () => {
    setError(null);
    const calls: Array<() => Promise<{ ok: boolean; error?: string }>> = [];
    if (userName.trim()) {
      calls.push(() => api.setSetting('owner_name', userName.trim()));
    }
    if (aboutYou.trim()) calls.push(() => api.updateIdentity('USER.md', aboutYou.trim()));
    for (const call of calls) {
      const r = await call();
      if (!r.ok) { setError(r.error ?? 'Could not save your profile.'); return; }
    }
    setSaved(true);
  };

  if (loadFailed) return <StepLoadFailed onRetry={() => setLoadTry((n) => n + 1)} />;

  return (
    <div className="space-y-4">
      <p className="scard__desc">Tell your agents about you. You can change it in Settings, Profile.</p>

      <div>
        <label className="flabel" htmlFor="profile-name">Your name</label>
        <input id="profile-name" type="text" value={userName} onChange={(e) => { setUserName(e.target.value); setSaved(false); }} placeholder="Your name"
          className="finput" />
      </div>

      <div>
        <label className="flabel" htmlFor="profile-about">About you</label>
        <textarea id="profile-about" value={aboutYou} onChange={(e) => { setAboutYou(e.target.value); setSaved(false); }} rows={5}
          placeholder="I run a small tech company in City, State. I prefer concise, direct communication..."
          className="glass-textarea w-full resize-none" />
        <p className="fhelp">Your work, projects and how you like to be answered.</p>
      </div>

      {error && <div className="note--bad" role="alert">{error}</div>}

      <button onClick={handleSave} disabled={!userName.trim() || !aboutYou.trim() || saved} className="btn btn--primary">
        {saved ? '\u2713 Profile saved' : 'Save profile'}
      </button>
    </div>
  );
};
