/**
 * "How the dojo works": a navigable text tour shown from the final
 * setup step. Two panes: a chapter list on the left, the selected chapter's
 * text on the right. Closes by the x, a backdrop click, "Got it" or Escape.
 */
import { useState, useEffect } from 'react';
import { Button, Dialog, Pick } from './ui';

interface Chapter {
  id: string;
  nav: string;
  title: string;
  body: string[];
}

const CHAPTERS: Chapter[] = [
  {
    id: 'orb',
    nav: 'The orb',
    title: 'The orb is your Dojo',
    body: [
      'Type or talk to your main agent here. It is the one you will use most.',
      'Click the orb to open Activity, Agents, Vault, Techniques, Tracker, Files, Ledger, Vitals and Settings.',
      'While a page or a canvas is open, the small orb brings you back to the chat, and the three lines beside it open the menu.',
    ],
  },
  {
    id: 'agents',
    nav: 'Your agents',
    title: 'A team, not just one agent',
    body: [
      'Your main agent calls in helpers to work side by side. A project manager keeps long work moving, a trainer turns repeated work into techniques, and a dreamer reviews the day while you sleep.',
      'Open Agents to meet them, recruit more, or give one its own model and personality.',
    ],
  },
  {
    id: 'memory',
    nav: 'Memory',
    title: 'The Dojo remembers',
    body: [
      'As you talk, the Dojo saves what matters (facts, preferences, decisions, people) in the Vault, so you do not have to repeat yourself.',
      'Browse, search and edit it all there.',
    ],
  },
  {
    id: 'providers',
    nav: 'Providers',
    title: 'Add an AI provider',
    body: [
      'Providers run your models. Open Settings, Providers and click Add provider.',
      'Pick a service (Anthropic, OpenAI, OpenRouter, DeepSeek or a local Ollama) and paste your API key. "Sync Models and Pricing" fetches its latest models.',
    ],
  },
  {
    id: 'models',
    nav: 'Models',
    title: 'Turn on the models you use',
    body: [
      'In Settings, Models, turn on the ones your agents may use. For services like OpenRouter, search the list and add them.',
      'Further down, choose a model for pictures, video, speech, music and transcription.',
    ],
  },
  {
    id: 'router',
    nav: 'The router',
    title: 'Let the Dojo pick the model',
    body: [
      'Sort models into tiers, from Light for simple work to Heavy for hard problems, and the router picks one for each request.',
      'It decides on this Mac, with no paid model call.',
    ],
  },
  {
    id: 'techniques',
    nav: 'Techniques',
    title: 'Reusable playbooks',
    body: [
      'Techniques are step-by-step playbooks. Teach the Dojo something once and the trainer can turn it into one for every agent.',
      'Browse, edit, publish or share them on the Techniques page.',
    ],
  },
  {
    id: 'channels',
    nav: 'Email & messaging',
    title: 'Connect accounts and channels',
    body: [
      "Settings, Channels lets your agents reach the outside world. Under Agent's Google Accounts, click Sign in to grant Gmail, Calendar, Drive, Docs and Sheets. Agent's Microsoft Accounts does the same for Outlook and OneDrive.",
      'There you also approve who can text your Dojo by iMessage, or connect a Twilio number for SMS.',
    ],
  },
  {
    id: 'voice',
    nav: 'Voice',
    title: 'Talk to your agents',
    body: [
      'In Settings, Voice, run it on this Mac (Phonon: 42 voices, starting with Easton) or in the cloud (Hume), pick a voice, and set how long it waits before answering.',
      'Audio stays on this Mac unless you choose a cloud voice.',
    ],
  },
];

export const DojoTutorial = ({ onClose }: { onClose: () => void }) => {
  const [active, setActive] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') setActive((i) => Math.min(i + 1, CHAPTERS.length - 1));
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') setActive((i) => Math.max(i - 1, 0));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const chapter = CHAPTERS[active];
  const atEnd = active === CHAPTERS.length - 1;

  return (
    <Dialog title="How the Dojo works" size="full" onClose={onClose}>
        <div className="dojo3-tut__main">
          <nav className="dojo3-tut__nav" aria-label="Tour chapters">
            {CHAPTERS.map((c, i) => (
              <Pick key={c.id} on={i === active} className="max-sm:w-auto" onClick={() => setActive(i)}>
                {c.nav}
              </Pick>
            ))}
          </nav>

          <div className="dojo3-tut__content" key={chapter.id}>
            <h3 className="t-title mb-2">{chapter.title}</h3>
            {chapter.body.map((p, i) => (
              <p key={i} className="t-body mb-3">{p}</p>
            ))}
          </div>
        </div>

        <footer className="dojo3-tut__foot">
          <Button kind="word" onClick={() => setActive((i) => Math.max(i - 1, 0))} disabled={active === 0}>
            Back
          </Button>
          <span className="t-desc">{active + 1} / {CHAPTERS.length}</span>
          {atEnd ? (
            <Button kind="main" onClick={onClose}>Got it</Button>
          ) : (
            <Button kind="main" onClick={() => setActive((i) => Math.min(i + 1, CHAPTERS.length - 1))}>Next</Button>
          )}
        </footer>
    </Dialog>
  );
};
