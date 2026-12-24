// Setup wizard step: the owner's name and the "about you" note. It only reports itself saved
// (and so only opens Next) when the server actually stored them.

import { useState, useEffect } from 'react';
import * as api from '../lib/api';
import { StepForm, type StepProps } from '../components/SetupFrame';
import { Field, LoadFailed, Note } from '../components/ui';

export const YourProfileStep = (step: StepProps) => {
  const [userName, setUserName] = useState('');
  const [aboutYou, setAboutYou] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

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
      setLoaded(true);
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
      if (!r.ok) { setError(r.error ?? 'Could not save your profile.'); return false; }
    }
    setSaved(true);
    return true;
  };

  if (loadFailed) return <LoadFailed what="your saved settings for this step" onRetry={() => setLoadTry((n) => n + 1)} />;

  return (
    <StepForm {...step} ready={loaded && !!userName.trim() && !!aboutYou.trim()} saved={saved} save={handleSave}
      lead="Tell your agents about you. You can change it in Settings, Profile.">
      <Field label="Your name">
        <input type="text" value={userName} onChange={(e) => { setUserName(e.target.value); setSaved(false); }} placeholder="Your name" />
      </Field>

      <Field label="About you" help="Your work, projects and how you like to be answered.">
        <textarea value={aboutYou} onChange={(e) => { setAboutYou(e.target.value); setSaved(false); }}
          placeholder="I run a small tech company in City, State. I prefer concise, direct communication..." />
      </Field>

      {error && <Note kind="error">{error}</Note>}
    </StepForm>
  );
};
