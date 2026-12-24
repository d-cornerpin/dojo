// The setup wizard's final "Enter" button: finishes setup, and stays on the wizard with the server's
// reason when setup is refused.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as api from '../lib/api';
import { Button, Note } from './ui';

export const LaunchButton = () => {
  const navigate = useNavigate();
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const handleLaunch = async () => {
    setLaunching(true);
    setLaunchError(null);
    const r = await api.completeSetup();
    if (!r.ok) {
      setLaunchError(r.error);
      setLaunching(false);
      return;
    }
    navigate('/');
  };

  return (
    <>
      <Button kind="main" busy={launching} onClick={handleLaunch}>Enter</Button>
      {launchError && <Note kind="error">{launchError}</Note>}
    </>
  );
};
