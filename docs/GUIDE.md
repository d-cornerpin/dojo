# The Dojo guide

A plain guide to every page and setting of your Dojo, in the names the menus show. Click the orb on the home screen to open the menu.

## Home

The home screen is your chat with an agent, under an animated orb. The orb shows whether the agent is idle, listening, thinking or speaking. The chat stays behind every page you open.
- Type, speak or drop a file into the message box to talk to the agent.
- Click the orb to open the menu: Activity, Agents, Vault, Techniques, Tracker, Files, Ledger, Vitals, Settings.
- While a page or a canvas is open, the small orb at the top brings you back to the chat; the three lines beside it open the menu.
- Use Reset to start a new session with the agent (it asks first), and Wordy to see the full detail of the agent's work.

## Activity

What your agents brought you: messages and files you did not ask for just then, answers that came while you were not looking, and what an agent waits on you for.
- The page opens on Open: what you have not seen, and what waits on you. A message leaves Open once you have opened or answered it; a question stays until you answer it or press "Done". Everything stays under All, with "You replied" on what you answered and "Done" on what you closed with "Done". Files lists the messages with files.
- Click a message to read all of it, open its files or reply. "Mark all seen" clears the number beside Activity.
- When you come back to the chat, "While you were away" shows up to three of the new messages. Click one to open it here.
- A question an agent leaves for you stays here, whatever channel it was asked on, until you answer it or press "Done". The task it belongs to waits, unless it repeats. The agent leaves one with `work_open(kind="task", assigned_to="user")`.
- When a website needs you, for a password or a code, your main agent hands you the page with `web_browse(action="hand_over")`. Press "Continue in browser", here or in the chat, do your part, then press "Return to agent": it goes on by itself.

## Agents

The page where you make, change, stop and remove agents.
- "+ Recruit" makes a new agent. The three dots hold "Agent threads" and "Form squad", which makes a group of agents.
- The speech bubble on an agent's card talks to it. A click on the card opens it: its model, "Dismiss", and "Settings", its page with its personality and its Access panel, which sets what it can do, reach, speak with, know and manage.
- A click on a squad's name shows what it is for, with "Edit" and "Delete". Drag a card to move an agent to another squad.
- On an agent's page, the "So far" card counts what it has done and "Export conversation" saves its chat to a file. Access and System prompt start closed there. An update puts the Dojo's own instructions back for the project manager, Trainer, Healer and Dreamer; your text is kept beside the file in ~/.dojo/prompts. A line under the box says who reads it: helpers follow the main agent's Rules section, the built-in agents do not. In Access, "What would happen if it tried this?" says whether one action would run, wait for approval or be refused. An agent's card shows the face you pick for it.
- On an agent's page, the "Long jobs" card sets how long an agent may show no sign of work before you are told. The default is 2 hours.

A long answer that hits the model's length limit is saved as a file in the agent's folder and finished there, not written again.

To make your agent's personality shorter and plainer, send it: "Read your personality file and rewrite it shorter and plainer. Keep my Rules section word for word. Show me the new text before you save it."

## Agent threads

The messages that pass between agents, and from the Dojo to an agent, for the agent you are viewing. Open it from the three dots on the Agents page. It shows the newest 200 messages and adds new ones as they arrive.

## Vault

What the Dojo remembers, in tabs: Entries (the memories, which you can read and change), Recently hidden, Summaries (how conversations are summarized), Dreams, Find and delete (search through everything said), Contacts and Credentials.
- Under Entries, open a memory to read, edit or delete it.
- Look up an old conversation under Find and delete.
- Under Summaries, open one to correct or delete it. Your correction counts from the next message on.
- Keep saved logins under Credentials. "Show" reveals one; Edit and Delete are behind the three dots beside it.
- Press "Bring back" under Recently hidden to restore a hidden memory. On Entries, "Keep" marks a memory the agent guessed as one you stand behind, and the type filter "Not yet kept by you" lists those. "Show older" loads more memories. The three dots at the top hold "Refresh" and "Bring in memories", which reads pasted notes into facts.

## Techniques

Reusable know-how you teach an agent.
- Start a new technique and a trainer talks you through it. What you type on the Technique Mat stays when you close it; Clear starts a new one over.
- Open a technique to read, edit or publish it. Unpublish and Delete are behind the three dots.
- Pin a technique with the pin button at the foot of its card. The switch at the top of a published card turns it on or off.

## Tracker

The task board: projects, tasks and schedules.
- "New task" adds work for the agents. The project picker beside the title chooses a project, and holds "New project", "Close this project" and "Delete this project".
- Click a card to open it: change its status, priority or agent, approve handed-in work or send it back, run a routine now, resume a paused one, or delete it.
- "All details" on an opened card has its schedule, past runs, activity and notes.
- "Yours" above the board lists what an agent waits on you for, asked in the chat or by text, mail or call. "Open" shows it in Activity, where you reply or press "Done".
- Drag a card between columns to change its state. Done and Closed are behind "Finished"; while you drag, both appear beside "New task" to drop on.
- "New task" has a "Start from" row: each button fills in a starter routine.
- "Assign to" starts on your main agent, which gets a new task when you pick nobody else.
- A window you typed or picked something in asks before Escape, its close button or a click beside it throws that away.

## Files

The files the agent made or showed you.
- Open a file in the canvas beside the chat.
- Download it.

## Ledger

What the agents cost.
- See the cost of each agent and each model.
- Set a budget for an agent.
- See your balance at a provider and refresh the price list.

## Vitals

The condition of the Dojo.
- See whether everything is running ("This Mac" and "Services" are two cards you open the same way), and read the log.
- Approve a repair when the Dojo asks.
- Send a test iMessage to check the connection.

## Settings

House rules. The tabs are Dojo, Providers, Models, Router, Profile, Security, Sensei, Channels, Integrations, Voice and Update. Each is described below. A card with much in it starts closed and says its state in one line. Press its head to open it; it opens by itself when something needs you. Unsaved changes to Access, your profile, an agent's instructions, safe senders, Dreaming, Healing and the test message are still there when you come back, until you sign out or reload. Passwords and keys are not kept.

### Settings → Dojo

The Dojo's own machinery.
A small arrow after a name opens what it means. A change is saved at once; a number when you leave its field.
- Acts on its own: off until you turn it on. On, the agent looks over what changed by itself and comes back to what it promised. The row shows what that cost this week.
- Helpers per agent and Helper depth: how many helpers one agent may have at once, and how deep helpers may make helpers.
- Local models at once: how many of the free models on this Mac stay loaded, and the state of the Dojo's own two. While a local model is busy, your question goes ahead of background work waiting for it.
- Web search: which search service the agents use, and its key.
- Remote access: reach your Dojo from anywhere through a Cloudflare tunnel.
- Orb: how much effort the animated orb spends drawing.
- Theme: Midnight or Daylight. The sun or moon at the top of every page switches too.
- Tour: Start reopens the short tour.
- Move to another Mac: Export saves your Dojo to a file, Import brings one in.
- Restart the Dojo: for when it looks stuck or asks for a restart.
- Old backups: the versions kept from before each update, and Clean up when there are more than needed.

### Settings → Providers

The companies whose models the Dojo can use.
- "Add provider" connects one with its key or address.
- Edit a provider to change its name, address, key or waiting times. Sync fetches its models and prices again. It never raises a model's saved context window or output limit: clear the box on the Models page and sync to take the provider's figure.
- Delete one you no longer use: it is under the three dots, and it asks first.

### Settings → Models

The models you allow the agents to use, grouped by provider.
- Each model is one line with its switch. Open a line to set what it can do, its price, context and reply size, or to delete it. A tap on an ability saves at once.
- Turning off a model that an agent uses asks first.
- Browse a provider's list, or add a model by its ID.
- The cards below pick the models for pictures, video, speech, music and transcription. The "Fallback vision model" reads pictures when the agent's own model cannot. Each agent's own model is chosen on its page under Agents.

### Settings → Router

How the Dojo picks a model for each message when an agent is set to choose automatically.
- Set which models fit an easy, a middle and a hard message, and in which order.
- Test the router with a sample message.
- Set the context window used for the automatic choice.
- See how often each tier was picked. "Keyword backup weights" is a card you open: the signals used when the router cannot match by meaning.

### Settings → Profile

Who you are, so the agents know.
- Your name.
- Your mailboxes.
- About you: a few lines the agents read to know you better.

### Settings → Security

- Where your data can leave this Mac: a list of what is sent out and to whom.
- Let your agent use sudo: off until you turn it on. On, your Mac password is saved and the Dojo types it into the sudo commands of your main agent, and of a helper you let use saved logins. The agent never sees it.
- Change password: needs at least 8 characters. Every other browser is signed out.
- Sign out clears your sign-in in this browser. A sign-in lasts while you keep using the Dojo and ends after 30 days unused.

### Settings → Sensei

Two service agents: the Dreamer, which tidies memory while you are away, and the Healer, which looks after the Dojo's health.
- Dreaming: choose the Dreamer's model and the time it dreams. "Run now" processes what has not been processed yet, and asks first.
- Healing: choose the Healer's model, time and mode (Active fixes routine problems, Monitor only reports). What it proposes to fix waits on Vitals for your approval. "Email report" mails you what it found and starts a new log.
- With "Auto (Smart Router)" as its model, the Dreamer or the Healer runs on what the router picks.

### Settings → Channels

How people reach your agent, and how the agent reaches your accounts.
- iMessage Bridge: talk to the agent by iMessage.
- Twilio: phone calls and texts.
- Agent's Google Accounts and User's Google Accounts, and the Microsoft accounts: connect mail, calendar and files.
- Connect a Google or Microsoft account from the dashboard on the Mac that runs the Dojo. Once connected, it works from anywhere.
- Each channel has a list of who may use it. The agent replies by itself only to people on the list. A message from anyone else still reaches the agent, without attachments and without an automatic reply, and the agent decides whether to tell you.
- If a person on a list sends the same iMessage or mail again after the agent has answered it three times, and you have said nothing in between, their messages wait, without an automatic reply, and you get one card. Alike messages the agent never answered, such as a run of delivery updates, are not held. Dismissing the card, or any message from you, ends the wait.

### Settings → Integrations

Other services the agent can use.
- Screen Sharing: see and control your Mac's screen from anywhere when your agent needs you.
- Plaud: bring in your recorded notes.
- GitHub: let the agent file a problem report on GitHub for you.

### Settings → Voice

How the agent sounds and listens.
- Pick the voice, the speed and the speech models. The voice on this Mac is Phonon: 42 English voices in five groups; Easton is the one it starts with. Preview plays the one chosen. Or use a cloud voice from Hume.
- "Conversation" holds how long the Dojo waits before it thinks you have finished speaking, voice interruption, sound effects and the hands-free wake word.
- Voice interruption: off until you turn it on. On, talking while the agent speaks stops its reply, in dashboard voice and on phone calls.
- A change of voice, speed, patience or speech model needs no reload. A change of the wake word, sound effects or voice interruption shows in the dashboard after you reload the page.

### Settings → Update

- Updates: check for a new version and read what changed before you update. Choose the Stable or the Preflight (early test) channel. Installing asks first.
- Earlier versions: roll back to an older version if an update does not suit you. It asks first.
- "What's new" shows what changed in the version you have now. When an update waits for a quiet moment, "Update now" applies it.

## How do I

### Connect a channel
Settings → Channels. iMessage Bridge: turn its switch on, open the card, add the people allowed to use it and press Save. Twilio: turn its switch on, open the card, connect with your Account SID and Auth Token, then add your numbers and people. Google or Microsoft: press Sign in on the card. To let the agent answer email by itself, turn on its send switch and add the people.

### Add a second email account
Settings → Channels → User's Google Accounts (your own mail) or Agent's Google Accounts (the agent's mail). Press Add account on the card (Sign in if it has none) and sign in. A Microsoft account has its own card on the same tab. Do it on the Mac that runs the Dojo.

### Add a provider
Settings → Providers → Add provider. Enter the key or address, save, then switch on its models under Settings → Models.

### Set a model
Settings → Models to allow models. Then open the agent from Agents and pick its model. To let the Dojo choose per message, set the agent to automatic and tune it under Settings → Router.

### Make a helper
Agents → "+ Recruit". Name it, say what it is for, pick its model, then set what it may do in its Access panel. Or ask your main agent to make one for you.

### Set up a routine
Tracker → "New task", then set its schedule (once, or repeating). A repeating schedule shows its next three run dates before you save. A starter routine can fill in the schedule for you. You can also ask your agent to set one up.

### Follow up only when nobody answered
Ask your agent, for example "remind me on Friday if the plumber has not answered my mail about the quote". On the day it looks in that mail conversation. When an answer is there, it ends by itself and you hear nothing.

### Clear out old mail
Ask your agent, for example "archive all newsletters older than a year". It counts what the search finds first, then changes all of it in one go. Archiving takes whole conversations out of the inbox and deletes nothing.

### Read costs
Ledger shows what each agent and model cost. Set a budget there to stop spending past a limit. A picture, video, song or spoken clip that would go past it is not started; jobs still running count as spent. Work that stopped at the limit because Ollama was down goes on by itself when Ollama is back.

### Update or roll back
Settings → Update. Check for updates, read the notes, then update. To go back, choose a version under Earlier versions.

### Change the agent's personality
Open the agent from Agents and edit its personality, or send the sentence in the Agents section above to have it tighten its own.

### Something looks wrong
Open Vitals. It shows what is running and offers repairs for you to approve.
