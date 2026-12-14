// Settings → Dojo: the tour's second door. Setup offers it at the end of
// setup; this card reopens the same component from the Dojo tab.

import { useState } from 'react';
import { DojoTutorial } from '../DojoTutorial';

export const TourCard = () => {
  const [open, setOpen] = useState(false);

  return (
    <div className="tile">
      <div className="scard__title">How the Dojo works</div>
      <div className="scard__desc">A short tour of the orb, your agents, memory and the main settings.</div>
      <div className="srow">
        <button type="button" className="btn" onClick={() => setOpen(true)}>Show me around</button>
      </div>
      {open && <DojoTutorial onClose={() => setOpen(false)} />}
    </div>
  );
};
