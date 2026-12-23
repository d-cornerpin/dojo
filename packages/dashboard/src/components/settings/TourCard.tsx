// Settings → Dojo: the tour's second door. Setup offers it at the end of
// setup; this card reopens the same component from the Dojo tab.

import { useState } from 'react';
import { DojoTutorial } from '../DojoTutorial';
import { Button } from '../ui';

export const TourCard = () => {
  const [open, setOpen] = useState(false);

  return (
    <div className="card">
      <div className="t-title mb-1.5">How the Dojo works</div>
      <div className="t-desc mb-3.5">A short tour of the orb, your agents, memory and the main settings.</div>
      <div className="flex items-center gap-2">
        <Button onClick={() => setOpen(true)}>Show me around</Button>
      </div>
      {open && <DojoTutorial onClose={() => setOpen(false)} />}
    </div>
  );
};
