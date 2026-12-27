import { useState, useEffect, useRef, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import * as api from '../lib/api';
import { OrbProvider, useDojoOrb } from '../components/orb/OrbProvider';
import { DojoOrb } from '../components/orb/DojoOrb';
import { Button, Field, Note } from '../components/ui';

/* The login gate: the living orb above a single password field. Login renders
   outside the signed-in room, so it brings its own OrbProvider. */
export const Login = () => {
  const { isAuthenticated } = useAuth();
  const [query] = useSearchParams();
  // Signed in, now or already: on to the page he wanted, leaving no sign-in form behind Back.
  if (isAuthenticated) return <Navigate to={ownPage(query.get('next'))} replace />;
  return (
    <OrbProvider>
      <LoginStage />
    </OrbProvider>
  );
};

/** `next` if it is an address of this dashboard, else the chat. */
const ownPage = (next: string | null): string =>
  next?.startsWith('/') && new URL(next, window.location.origin).origin === window.location.origin ? next : '/';

function LoginStage() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isFirstRun, setIsFirstRun] = useState<boolean | null>(null);
  const { login } = useAuth();
  const dojoOrb = useDojoOrb();
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const check = async () => {
      const result = await api.getSetupStatus();
      setIsFirstRun(result.ok ? result.data.isFirstRun && !result.data.steps.identity : false);
    };
    check();
  }, []);

  useEffect(() => { dojoOrb.setEmotion('excited'); }, [dojoOrb]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;

    setIsSubmitting(true);
    setError(null);

    const loginError = await login(password);
    if (loginError) {
      setError(loginError);
      setIsSubmitting(false);
      dojoOrb.setEmotion('confused');
    }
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
