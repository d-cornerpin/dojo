/**
 * "How the dojo works": a navigable text tour shown from the final
 * setup step. Two panes: a chapter list on the left, the selected chapter's
 * text on the right. Closes by the x, a backdrop click, "Got it" or Escape.
 *
 * Rendered through a portal into .dojo3-stage so it escapes the setup card's
 * backdrop-filter (which would otherwise trap position:fixed) while still
 * inheriting the dojo's tokens + .btn styling.
 */
import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ModalShell } from './ModalShell';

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
      'Click the orb to open Agents, Vault, Techniques, Tracker, Files, Ledger, Vitals and Settings.',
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
      "Settings, Channels lets your agents reach the outside world. Under Agent's Google Accounts, click Connect to grant Gmail, Calendar, Drive, Docs and Sheets. Agent's Microsoft Accounts does the same for Outlook and OneDrive.",
      'There you also approve who can text your Dojo by iMessage, or connect a Twilio number for SMS.',
    ],
  },
  {
    id: 'voice',
    nav: 'Voice',
    title: 'Talk to your agents',
    body: [
      'In Settings, Voice, pick a voice, run it on this Mac (Kokoro) or in the cloud (Hume), and set how long it waits before answering.',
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

  const host = (typeof document !== 'undefined' && document.querySelector('.dojo3-stage')) || (typeof document !== 'undefined' ? document.body : null);
  if (!host) return null;

  const chapter = CHAPTERS[active];
  const atEnd = active === CHAPTERS.length - 1;

  return createPortal(
    <ModalShell onClose={onClose} label="How the Dojo works" backdropClassName="dojo3-tut-backdrop" panelClassName="dojo3-tut dojo3-tut--wide [&>.modal-close]:self-end">
        <header className="dojo3-tut__head">
          <h2 className="dojo3-tut__title">How the Dojo works</h2>
        </header>

        <div className="dojo3-tut__main">
          <nav className="dojo3-tut__nav" aria-label="Tour chapters">
            {CHAPTERS.map((c, i) => (
              <button
                key={c.id}
                type="button"
                className={`dojo3-tut__navbtn ${i === active ? 'is-active' : ''}`}
                aria-current={i === active ? 'true' : undefined}
                onClick={() => setActive(i)}
              >
                {c.nav}
              </button>
            ))}
          </nav>

          <div className="dojo3-tut__content" key={chapter.id}>
            <h3 className="dojo3-tut__sec-title">{chapter.title}</h3>
            {chapter.body.map((p, i) => (
              <p key={i} className="dojo3-tut__sec-body">{p}</p>
            ))}
          </div>
        </div>

        <footer className="dojo3-tut__foot">
          <button
            type="button"
            className="btn dojo3-tut__back"
            onClick={() => setActive((i) => Math.max(i - 1, 0))}
            disabled={active === 0}
          >
            Back
          </button>
          <span className="dojo3-tut__count">{active + 1} / {CHAPTERS.length}</span>
          {atEnd ? (
            <button type="button" className="btn btn--primary" onClick={onClose}>Got it</button>
          ) : (
            <button type="button" className="btn btn--primary" onClick={() => setActive((i) => Math.min(i + 1, CHAPTERS.length - 1))}>Next</button>
          )}
        </footer>
    </ModalShell>,
    host,
  );
};
