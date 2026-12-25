import { useState, useEffect, useRef, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import * as api from '../lib/api';
import { OrbProvider, useDojoOrb } from '../components/orb/OrbProvider';
import { DojoOrb } from '../components/orb/DojoOrb';
import type { OrbEmotionName } from '../components/orb/types';
import { Button, Field, Note } from '../components/ui';

/* Expressive, transient moods the idle orb drifts through while it waits at
   the gate (each eases back to rest after a few seconds). */
const IDLE_MOODS: OrbEmotionName[] = [
  'calm', 'curious', 'excited', 'joyous', 'mad', 'sympathetic', 'confused', 'success', 'sheepish',
];

/* The login gate: the living orb above a single password field. Login renders
   outside the signed-in room, so it brings its own OrbProvider. */
export const Login = () => (
  <OrbProvider>
    <LoginStage />
  </OrbProvider>
);

function LoginStage() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isFirstRun, setIsFirstRun] = useState<boolean | null>(null);
  const { login } = useAuth();
  const navigate = useNavigate();
  const dojoOrb = useDojoOrb();
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const check = async () => {
      const result = await api.getSetupStatus();
      setIsFirstRun(result.ok ? result.data.isFirstRun && !result.data.steps.identity : false);
    };
    check();
  }, []);

  /* Let the greeting settle, then drift through a different mood every 15 seconds. */
  useEffect(() => {
    const timers = new Set<number>();
    const after = (ms: number, fn: () => void) => {
      const id = window.setTimeout(() => { timers.delete(id); fn(); }, ms);
      timers.add(id);
      return id;
    };

    dojoOrb.setEmotion('excited');

    let last: OrbEmotionName = 'excited';
    const pickMood = (): OrbEmotionName => {
      let next = last;
      while (next === last) next = IDLE_MOODS[Math.floor(Math.random() * IDLE_MOODS.length)];
      last = next;
      return next;
    };
    /* release whatever's showing (eases to rest), then ease the next mood in */
    const transitionTo = (name: OrbEmotionName) => {
      dojoOrb.setEmotion(null);
      after(620, () => dojoOrb.setEmotion(name));
      last = name;
    };

    let drift: number | undefined;
    after(5000, () => {
      transitionTo('calm');
      drift = window.setInterval(() => transitionTo(pickMood()), 15000);
    });

    return () => {
      for (const id of timers) window.clearTimeout(id);
      if (drift) window.clearInterval(drift);
    };
  }, [dojoOrb]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;

    setIsSubmitting(true);
    setError(null);

    const loginError = await login(password);
    if (loginError) {
      setError(loginError);
      setIsSubmitting(false);
      dojoOrb.setEmotion('mad');
      return;
    }

    const setupResult = await api.getSetupStatus();
    navigate(setupResult.ok && setupResult.data.isFirstRun ? '/setup' : '/');
  };

  return (
    <div ref={stageRef} className="dojo3-stage dojo3-login">
      <div className="dojo3-stage__main">
        {/* Force the full/heavy orb and skip the per-user orb_quality fetch:
            pre-auth that authed fetch 401s → /login reload loop. */}
        <DojoOrb stageRef={stageRef} quality="full" />

        <div className="dojo3-login__center card">
          <h1 className="room-word">Dojo</h1>
          <form onSubmit={handleSubmit} className="dojo3-login__form">
            <Field label={isFirstRun ? 'Create password' : 'Password'}>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                autoComplete={isFirstRun ? 'new-password' : 'current-password'}
              />
            </Field>
            {error && <Note kind="error">{error}</Note>}
            <Button kind="main" busy={isSubmitting} disabled={!password.trim()} type="submit">{isFirstRun ? 'Set password' : 'Sign in'}</Button>
          </form>
        </div>
      </div>
    </div>
  );
}
