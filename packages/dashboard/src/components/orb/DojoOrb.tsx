import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { OrbMarks } from '../ui/OrbMarks';
import { createOrbEngine } from './engine';
import type { OrbEngine } from './types';
import { useOrbRegistration } from './OrbProvider';
import {
  getOrbQualityCached,
  refreshOrbQualityFromServer,
  subscribeOrbQuality,
  type OrbQualityPref,
} from './orbQuality';

interface DojoOrbProps {
  /* Stage that supplies the orb position and size. */
  stageRef?: React.RefObject<HTMLElement | null>;
  className?: string;
  onActivity?: (value: string) => void;
  /* Force a fixed quality instead of reading the per-user orb_quality setting. */
  quality?: OrbQualityPref;
}


export function DojoOrb({ stageRef, className, quality, onActivity }: DojoOrbProps) {
  const sky = useRef<HTMLCanvasElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const engine = useRef<OrbEngine | null>(null);
  const register = useOrbRegistration();
  const [pref, setPref] = useState(() => quality ?? getOrbQualityCached());

  useEffect(() => {
    // A forced quality keeps the login page independent of authenticated settings.
    if (quality) return;
    let pending = true;
    const unsubscribe = subscribeOrbQuality(value => {
      pending = false;
      setPref(value);
    });
    void refreshOrbQualityFromServer().then(value => { if (pending) setPref(value); });
    return () => { pending = false; unsubscribe(); };
  }, [quality]);

  useLayoutEffect(() => {
    if (!root.current || !sky.current) return;
    const orb = createOrbEngine(root.current, sky.current, stageRef?.current ?? root.current.parentElement!, onActivity);
    engine.current = orb;
    register(orb);
    return () => {
      orb.destroy();
      engine.current = null;
      register(null);
    };
  }, [stageRef, register, onActivity]);

  useLayoutEffect(() => { engine.current?.setQuality(quality ?? pref); }, [quality, pref, stageRef, register]);

  return (
    <>
      <canvas className="orb-sky" ref={sky} aria-hidden="true" />
      <div ref={root} className={`dojo3-orb-glass-wrap ${className ?? ''}`.trim()}>
        <div className="orb-globe" role="img">
          <canvas />
          <OrbMarks />
        </div>
        <div className="orb-progress" role="progressbar" aria-label="Job progress"><i /></div>
      </div>
    </>
  );
}
