<p align="center">
  <img src="packages/dashboard/public/dojologo.svg" alt="Agent D.O.J.O." width="120" />
</p>

<h1 align="center">Agent D.O.J.O.</h1>
<p align="center"><strong>Delegated Operations & Job Orchestration</strong></p>

<p align="center">
  Your AI agents don't train themselves.<br/>
  This is where they learn to fight.
</p>

<p align="center">
  <a href="https://github.com/d-cornerpin/dojo/releases/latest"><strong>Download the Installer</strong></a> ·
  <a href="#quick-start">Enter the Dojo</a>
</p>

---

## Strike First. Strike Hard. No Mercy.

Look, most people run ONE AI agent and think they're hot stuff. That's like showing up to the All Valley with a yellow belt.

Agent D.O.J.O. is a full combat-ready AI dojo running on YOUR Mac. You've got a Sensei calling the shots, a squad of fighters executing missions, a Dreamer that makes sure nobody forgets a damn thing, and a war room dashboard where you watch it all go down in real time.

You give the order. Your agents handle the rest. They plan. They fight. They remember. They don't quit until the job is done.

**This isn't some cloud-hosted, hand-holding, ask-me-nicely AI toy.** This is self-hosted. Everything runs on your machine. Your data stays on your machine. No one's watching. No one's throttling you. You're in control.

## What's in the Dojo

**The Sensei (Primary Agent)**
Your main fighter. Takes your commands, breaks them down, recruits a squad, delegates the work, and reports back when the mission is complete. The Sensei doesn't just work: it remembers everything about you. Your preferences, your projects, your decisions. That's not a chatbot. That's a weapon.

**The Planner (PM Agent)**
Every dojo needs discipline. The Planner watches the tracker board, pokes agents that slack off, and escalates problems before they become disasters. It never sleeps. It never looks the other way. If your agents aren't fighting, the Planner wants to know why.

**The Trainer (Technique Agent)**
Your agents can learn new moves and save them as reusable techniques. The Trainer helps you build these, step by step, so any agent in the dojo can pick them up and execute. Other agents can even send the Trainer new moves they've discovered in the field. Train once, fight forever.

**The Dreamer**
Every night at 3 AM, the dojo dreams. The Dreamer wakes up, reads through every conversation from the day, and pulls out the knowledge that matters: facts, decisions, preferences, procedures, relationships. It locks them into the vault so your agents never forget. The engine also finds work that keeps repeating and sends it to the Trainer to turn into techniques. When the first-run dream fires after setup, it moves reference facts from your profile into the vault and trims the profile: fewer tokens wasted, same firepower.

**Squads**
Need a research team? Form a squad. Need five agents hitting different APIs at once? Form a squad. Agents work in parallel, share context, and clean up when they're done. No dead weight.

## The Belt System

| Rank | What It Means |
|------|--------------|
| **Sensei** | Permanent. The masters. Can't be dismissed. They run the dojo. |
| **Ronin** | Persistent warriors. Survive restarts. Stay until the job is done, or until you or the main agent end them. |
| **Apprentice** | Temporary fighters. They come in, do the job, and vanish like smoke. |

## The Arsenal

**The Vault (Long-Term Memory)**: Your agents don't get amnesia. Every important fact, decision, and preference gets stored in a persistent memory vault that survives compaction. Agents instinctively save knowledge as they learn it and search the vault when they need something outside their context window. The Dreamer processes raw conversations nightly. Pinned memories are always in context. Permanent memories never decay. Your dojo remembers everything: weeks, months, forever.

**Multi-Provider AI**: Anthropic, OpenAI, OpenRouter, Ollama. Cloud models, local models, or both. The smart router picks the best fighter for each round automatically.

**Technique System**: Your agents learn moves and save them. Research techniques. Deployment techniques. Monitoring techniques. Build them with the Trainer, publish them, equip them on any agent. The engine spots work that keeps repeating and sends it to the Trainer for refinement.

**Project Tracker**: Kanban board. Scheduled tasks. Recurring missions. Dependency chains. The Planner watches everything and hits agents with a poke if they stall. Even the Dreamer uses the tracker: nobody gets a free pass.

**iMessage Bridge**: Step away from the dojo and your agents reach you through iMessage. Toggle between "In the Dojo" and "Out": when you're out, they text you the important stuff. No spam. Just the hits that matter.

**Remote Access**: Cloudflare Tunnel built in. Access your dojo from anywhere. One toggle. No config. Your dojo follows you.

**Watchdog**: An independent process that monitors the whole platform. If the dojo goes down, it restarts it. If something's wrong, it texts you. It doesn't answer to the main server. It answers to no one.

**Menu Bar App**: Right there in your menu bar. Click it to enter the dojo, check status, start or stop the server. No bookmarks. No terminals. Just click and fight.

**Wordy Mode**: Sometimes you want to see every tool call, every API hit, every move your agent makes. Sometimes you just want the conversation. One toggle. Your call.

## Quick Start

### The Easy Way (Recommended)

1. Download **[Agent-DOJO-Installer.pkg](https://github.com/d-cornerpin/dojo/releases/latest)**
2. Double-click it
3. The setup wizard walks you through everything: providers, models, agents, the Dreamer
4. Your dojo is live. The first dream fires automatically and locks in everything you told it about yourself.

### The Hard Way (From Source)

```bash
git clone https://github.com/d-cornerpin/dojo.git
cd dojo
npm install
npm run dev
```

Open `http://localhost:3000` (dev) or `http://localhost:3001` (production). Bow to the mat.

## Requirements

- macOS 13+ (Ventura or later)
- 16GB RAM minimum. The Dojo runs two small local models of its own (about 6GB), so it needs the room. More is better. Always more.
- Node.js 22+
- Internet for cloud AI providers. Or go fully local with Ollama. Your call, your dojo.

## Architecture

```
┌─────────────────────────────────────────────┐
│              The War Room                    │
│         (React + Tailwind + Vite)            │
├─────────────────────────────────────────────┤
│              The Engine                      │
│           (Hono + Node.js)                   │
│  ┌─────────┐ ┌──────────┐ ┌──────────────┐  │
│  │ Agent   │ │ Mission  │ │  Technique   │  │
│  │ Runtime │ │ Tracker  │ │   Library    │  │
│  └─────────┘ └──────────┘ └──────────────┘  │
│  ┌─────────┐ ┌──────────┐ ┌──────────────┐  │
│  │ Memory  │ │  Model   │ │   iMessage   │  │
│  │ Vault   │ │  Router  │ │    Bridge    │  │
│  └─────────┘ └──────────┘ └──────────────┘  │
│  ┌─────────┐                                 │
│  │Dreaming │ ← Nightly memory consolidation  │
│  │ Engine  │                                 │
│  └─────────┘                                 │
├─────────────────────────────────────────────┤
│            SQLite (WAL mode)                 │
├─────────────────────────────────────────────┤
│    Watchdog    │    Menu Bar    │   Tunnel   │
└─────────────────────────────────────────────┘
```

## Commands

```bash
~/.dojo/scripts/start.sh      # Open the dojo
~/.dojo/scripts/stop.sh       # Close the dojo
~/.dojo/scripts/status.sh     # Check who's fighting
~/.dojo/scripts/backup.sh     # Protect your work
~/.dojo/scripts/restore-db.sh # Put your data back after a bad update
~/.dojo/scripts/IF-AN-UPDATE-FAILS.md  # The procedure, in plain language
~/.dojo/scripts/uninstall.sh  # Sweep the leg (uninstall)
```

## Data & Privacy

- Everything stored locally in `~/.dojo/`
- API keys are kept in a file only your Mac account can open, and agents are refused if they try to read it; saved logins are encrypted
- No telemetry. No analytics. These go out of your Mac: calls to the model providers you pick, messages on your channels, web searches and pages your agents open, checks for updates and model prices, the dashboard if you switch on remote access, and a file when an agent makes a public link for it.
- **Your dojo. Your data. Your rules.**

## Tech Stack

- **Backend:** Hono (Node.js), SQLite (better-sqlite3), WebSocket
- **Frontend:** React 18, Tailwind CSS, Vite
- **AI:** Anthropic, OpenAI, OpenRouter, Ollama
- **Native:** Swift (menu bar), launchd (services), AppleScript (iMessage)
- **Deploy:** pkgbuild/productbuild (.pkg installer)

## License

Copyright 2026 Agent D.O.J.O. Contributors. All rights reserved.

---

<p align="center">
  <em>Fear does not exist in this dojo.</em>
</p>
