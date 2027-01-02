# Changelog

## 2.442.3 — 2027-01-02

- On a phone, a waiting conversation's sheet no longer opens with a ring around its × button.
- The Setup guide buttons on a phone are big enough for a thumb, with larger words.

## 2.442.2 — 2027-01-02

- On a phone, the × of a waiting conversation's sheet and the webhook log button now sit in the middle of their buttons.

## 2.442.1 — 2027-01-02

- On a phone, the tabs of the Control panel, Costs and Settings are one line that slides again, instead of a block that filled much of the screen.
- The top of the Control panel on a phone is tidier: Close sits in the corner, and the machine that hosts the costs has a wider chooser.
- **A conversation no longer stays "waiting" for days.** When the result of a wait cannot be delivered, the wait ends one hour after its time limit. The chat says so, the conversation goes back to your review list, and the agent can start another wait.
- A wait that an agent started in a turn resumed after an update now continues on that turn's account. Without one, its result could stay in the queue for good on a machine that only uses connection pools.
- An agent whose wait reached its time limit is told that it may start the wait again if the condition still matters.

## 2.442.0 — 2027-01-01

- Added a guided first-time onboarding wizard covering harness setup, persona tracks and Quick start, decision models, connection pools, AWS Control panel monitoring (with IAM role recommendation and copyable policy JSON), clusters over VPN/Tailscale/public domain/Relay, workspaces and Git, AI-DLC, Bob Master, and Meet Bob. Reopen the Setup guide anytime from Bob's floating icon, Spotlight, or Settings.
- Added OpenAI Decisions (`gpt-6-luna` via `POST /v1/decisions`) as a first-class decision model across System AI, Classifiers, Routing, Guardian, Bob Master, and Secrets.

## 2.441.1 — 2027-01-01

- A chat now scrolls only up and down. Long words, links, code lines, tool output and tables wrap inside it instead of letting you drag it sideways.
- Conversation and project menus were put in order: related actions stand together, each has its own icon, Delete is last, and on a phone the menu says what it acts on.
- On a phone, tabs, toolbars and action buttons in Settings, Home, Costs, Issues and dialogs now line up in even rows.
- Names that were cut off or overlapped on a phone, such as a project's "to review" note, a long project name and the machine under a chat's title, are readable again.
- Error messages on a phone keep their words readable, with their buttons below.
- Search results now start their titles at the same place.

## 2.441.0 — 2027-01-01

- **Monitors for EKS and fifteen other kinds of resources.** **Add a monitor** in the Control panel's **Alerts** watches every cluster, service, group, database, queue or whatever else you choose, and tells you when one has a problem: pods that find no machine, fewer machines than wanted, calls that fail, messages that wait too long. What matters most is ticked already, and you can change the numbers in each sentence. **Look now** shows what it would find before you save it. Any other metric of CloudWatch can have a limit too.
- **Healthy scaling raises no alert.** What an Auto Scaling group, an EKS cluster or an ECS service adds and removes within its limits no longer counts as a jump, as unusual spending or as something suspicious, and is one line on the page. You are still told when a group is new, costs more than its limits allow or does not get the machines it wants, and when a person starts or deletes its machines.
- **This needs more read rights in AWS.** Copy the policy again under **The permissions this needs in AWS**. Until then the page says what AWS refused, and a group whose limits cannot be read may double before you are told.
- **Suppress an alert by its address, or by more.** “Suppress…” stands below every alert and anomaly in the Control panel. For somebody who worked from an unknown address it offers this address, every unknown address of this person, anything from this address, everything this person does, or everything of this kind. One press saves it, and you can undo it.
- **Switch an alert off right where it told you something.** That is always the last choice. What is found stays under **Anomalies**.
- **What you suppress now leaves Anomalies too.** It used to stay in that list. Reports and the AI's analysis leave it out as well. **Suppressed** shows it by itself, with “Tell me again…”. Each alert lists what it suppresses, and ✕ beside an entry has it told again.
- **An address you leave out stands for itself.** Leaving out 10.0.0.1 used to leave out 10.0.0.12 as well.
- **You see when Bob opens a conversation about a finding.** The buttons say that they open one, and Bob's window counts the time until it is there. If it cannot be opened, he says why in plain words, and “Working on…” no longer stays in his chat.
- **Machines that have run for months are no “first use”.** An account that you added on the first or second day of a month could be told “First use of ec2” all the same.

## 2.440.0 — 2026-12-31

- **You can choose the stages of an AI-DLC conversation.** The new conversation dialog shows the stages AWS's matrix ticks for the type of work, and you can tick or untick them. While the work runs, **Change stages** in the progress bar does the same and tells the agent. Setup stages always run, and started or finished stages stay.

## 2.439.1 — 2026-12-31

- **AI-DLC conversations follow AWS's Stage-by-Scope Matrix.** The first message now names AWS's track and lists the stages the matrix marks for it, so a bugfix no longer gets told to go through Ideation. The agent adds or drops a stage only when you agree. The list comes from the AI-DLC version in the project, so it follows AWS's updates, and the progress bar uses the same one.

## 2.439.0 — 2026-12-31

- **AI-DLC conversations show their progress.** A bar above the messages names the track, its depth, the current stage and how many are done. Open it to see every stage by phase, which ones wait for you, and what changed. It updates while you watch, including when the track changes. The agent reports each stage as it goes, and what AWS's AI-DLC writes in the folder is read too.

## 2.438.2 — 2026-12-31

- **The list of automation runs no longer freezes the app.** For each run, it searched all of the project's saved usage for that run's tokens and cost. That search could never find anything, and with many runs and a long history it stopped a Mac for 52 seconds. The search is gone. The figures on the page stay as they were: tokens and cost were already always zero, with every run counted as missing.

## 2.438.1 — 2026-12-31

- **A turn no longer stops at a passing "502 status code (no body)".** When a subscription is used through another of your machines and the web server in front of it answers 502, 503 or 504 with nothing in it, Joint Bob now waits and tries again for up to five minutes, the same as when that machine cannot be reached.
- **Joint Bob continues an interrupted turn for you.** If a turn still fails with one of these errors, it tries again after one minute, and once more after three minutes if that fails too: it sends a short "continue" message, or your own message again when nothing had run yet. It does not do this once you write or press Stop, or for team, automation and auto respond turns, which retry on their own. A restart or update of Joint Bob in between drops the waiting message.

## 2.438.0 — 2026-12-31

- **Settings → AI-DLC.** Choose the model that reads your words and what new setups start with: roles, types of work, depth, merge rules and automatic updates. Shared with your own machines.
- **`ws` updated to 8.23.4**, closing two high-severity denial-of-service advisories in the WebSocket library.
- **Syncing to another machine no longer freezes the server for ten seconds at a time.** A machine that had never recorded a private conversation could lock itself on every attempt, and the events stayed unsent.
- **AI-DLC uses Full Auto by default**, for reading what you write and for the automations it creates.
- **No new conversation opens on a model the machine cannot run.** An unavailable Pi default gives way to one that runs, shown in Settings → Harnesses, and saved choices move only to models this machine can run.

## 2.437.1 — 2026-12-30

- **Bob and quick notes no longer give up on a busy machine after 30 seconds.** A new conversation now has up to two minutes to open, as scheduled runs do. If it still does not open, the message says that nothing was sent, so you can safely try again.

## 2.437.0 — 2026-12-30

- **Retired models are replaced everywhere.** Saved defaults, pools, automations, routing and existing conversations move to the replacement, for example `gpt-6-astra` to `gpt-6.3-astra` and `gpt-6.1-sol` to `gpt-6.2-sol`. A choice moves only when this machine lists the replacement.
- **Full Auto by default.** New automations and conversations Bob starts use Full Auto, and Joint Bob's own work set to Automatic uses the model Full Auto picks.

## 2.436.0 — 2026-12-30

- **You choose the model that reads your words.** AI-DLC's **About you** and **About the company** steps have a **Model that reads it** picker. Automatic stays the default.
- **A model that is gone no longer stops the reading.** When the automatic model is not available on this machine, the step says which one it is and selects one that is.

## 2.435.0 — 2026-12-30

- **AI-DLC can assess a company instead of building software.** Choose **Assessment** in **AI-DLC**, add the people taking part and their flows, and start a conversation saying who is in the room. It interviews them, finds which processes depend on each other and which stand alone, asks about data, permissions and how they communicate, and writes a plan with milestones.
- **It can listen to the meeting, if you choose to.** Speech becomes text as people talk, and questions worth asking pop up. Stopping saves the transcript in the project.
- **Update every machine that shares the project.** Older releases do not know about assessments.
- **A security notice in a bundled package (`minimatch`) is fixed.**

## 2.434.0 — 2026-12-29

- **Every alert in the Control panel now says what to do about it, with buttons that get it done.** Below each alert, anomaly and finding stands a line of advice and a button for each step, such as “Find out who it was”, “Lock them out” or “Find what to save”. Press one and Bob begins at once, with everything the page knows about it. Before he changes anything in an account, he tells you what and waits for your yes. The messages that alerts send you begin with the same advice.
- **“Don't tell me again…” keeps an alert quiet from now on.** It offers what this alert can leave out: this person on other networks, anybody at this address, anything under $20, or the whole alert. Or say it in your own words. What you leave out goes from the list and the left bar at once, and you can undo it.
- **The list holds only what your alerts would still tell you.** After you change an alert, what it would not tell you any more is gone from the page and the left bar.
- **No more second alert about “unknown”.** Amazon's record leaves out who it was for some steps of a remote session. Those were told as an act of somebody unknown, on top of the alert about the person.
- **Every event in the Control panel has a timestamp you can see.** Alerts, changes and what people did show when it happened, to the second, in your own time and then in UTC: 29 Dec, 14:32:15 (12:32:15 UTC). It stands out from the grey details beside it.
- **An alert shows when the thing happened, not when you were told.** If more than ten minutes lie between the two, it says when you were told as well.

## 2.433.1 — 2026-12-29

- **Agents can run `git clone`.** The git guard on every machine used to refuse it. Creating branches and worktrees stays refused, inside a clone too.

## 2.433.0 — 2026-12-29

- **AI-DLC has a Designer role.** It is asked about what using the product should feel like, the main screens and flow, and the look.
- **AI-DLC has a PoC path.** A demo for a customer: choosing **PoC** as the type of work ticks Product / PM, Designer and Tech Lead, and the demo is never merged into a delivery branch or handed to automations.
- **Projects already set up have to tick PoC.** Open **AI-DLC**, tick it on the scopes step and save. Update every machine first: older releases cannot read a setup that lists PoC or Designer.

## 2.432.2 — 2026-12-29

- **New conversations know the project uses AI-DLC.** Every conversation in a set-up project is told where its settings are, also one started without the AI-DLC tick.
- **Typing `/aidlc` works.** Joint Bob adds AWS's files to the folder before the message reaches Claude, Codex or Kiro.
- **New worktrees of a Git project have the setup before it is pushed.** They used to start from the remote branch without it.

## 2.432.1 — 2026-12-29

- **AI-DLC says why it cannot be saved.** When a setting was missing, **Plan & approve** showed a plain grey line under a greyed-out button. It now says what has to be filled in, names the field, and **Fill it in** takes you there.

## 2.432.0 — 2026-12-29

- **See which machine hosts a project's costs, and work on them from every machine.** **Settings → Control panel** now lists every project whose costs are followed, on this machine or another one, with its host. A project's own settings begin with the host too, and another machine can be chosen there. Everybody who has the project sees its costs and can change what is followed, the alerts, the reports and the settings, on each of its machines and whether or not they own the project. A machine that has the project but no line to the host gets there through the machine that shares it with both.
- A kill switch stays for the person who set the costs up and for the admins of the machines that have the project. A host with **Let other people's machines create, change and run automations here** off only lets them look, and the page says so.
- Costs stay with whoever set them up, with their keys, also after somebody else changed something.

## 2.431.2 — 2026-12-29
- When you leave the page while taking over a conversation and the other machine does not answer, Joint Bob no longer sends an error report. The next takeover settles the transfer.

## 2.431.1 — 2026-12-29
- **The log says why Bob auto found no model.** When a sign-in in a subscription pool could not list its models, Bob auto left it out without a word, and the turn only said "no candidate available". The node log now names the sign-in and the reason.

## 2.431.0 — 2026-12-28

- **Change an alert where you see it.** On the Control panel, the pencil beside a raised alert, an unusual cost or something suspicious now opens a box right below it, always for the alert that told you. Say in your own words what should change and press **Try it**. The box says what the alert would be, and the list shows which of the alerts it raised would still have come and which would not. Nothing is saved before you press **Save**. The pencil used to open a form elsewhere on the page, and while another alert was open there, it stayed on that one.
- **“Unusual spending” counts what it really cost.** An alert from $5 tells you once the costs are really $5 above the usual. It used to tell you as soon as the cost an hour would have come to that in a day, so machines that ran for a few minutes set it off. Earlier ones that never cost that much leave the list of anomalies.
- When the machine that reads the costs runs an older Joint Bob, the page says that it needs an update. It used to show an internal error.
- The form for an OpenAI account says where its admin key is kept and who gets it.

## 2.430.0 — 2026-12-28

- **AI-DLC without automation.** Tick **Local only: no automations for now** in the wizard to set up just what AI-DLC conversations need. No automations, webhooks or CI workflows are created, changed or removed. Untick it later to add them.
- **AI-DLC is updated like the other agent tools.** Joint Bob installs and updates AWS's AI-DLC along with Pi, Codex, Claude and Kiro, and shows it in **Settings → Updates**.
- **New conversations start on the newest version.** Joint Bob checks AWS and brings the AI-DLC files in the folder up to date, for Claude, Codex and Kiro.
- **Older conversations ask first.** When you continue one whose folder is on an older version, choose **Upgrade** or **Keep**. The version belongs to the folder, so conversations sharing a folder share it.
- **Removed:** the per-project **Install new AWS versions by themselves** option and the control center message about new versions.

## 2.429.0 — 2026-12-28

- **AI-DLC can start from your own words.** A new setup now opens on an optional **About you** step. Write about the product, how you see the process and your roles; the System AI agent reads it and fills in the wizard instead of the recommended answers. Skip it to keep the recommended ones.
- **Your automations are reviewed there too.** It says what each existing automation does, which AI-DLC job it covers and what to watch out for. A matching one is imported, so no second one is created.
- **You see what changed.** Every answer that differs from the recommended one is listed with a way to its step. Nothing is saved before you approve the plan.

## 2.428.0 — 2026-12-28

- **Movable Bob button**: Bob's floating button can now be dragged anywhere on screen (position persists across reloads) or dragged onto the bottom trash zone to hide it. Open Cmd+K (Ctrl+K on Windows/Linux) and type "Master Bob" to bring the button back or reset its position.

## 2.427.0 — 2026-12-28

- **Bob Master scrolls everywhere.** "Scroll down", "Scroll down a bit" and "Go to the end of the document" now work in Word, Excel, web pages, lists and editors, wherever the keyboard is, in well under a second. "Scroll down slowly so I can read" goes on by itself until you say "stop", and "faster" or "slower" changes its pace. You can say it while Bob is busy with something else. Word used to jump back to the top, because Bob went by what Word says about its own scroll bar.
- **Bob goes on where the work leads.** When a file, an attachment or a link that Bob opens comes up in another app, Bob goes on there. It used to stay in the first window, see no change there and do the same again.
- **Bob opens attached files.** "Open the attached Word file" works in Outlook, in about a second. Outlook shows the files of an email in a kind of list whose entries offer nothing to press, so Bob left them out. Lists of this kind in other apps, such as the pages beside a document in Preview, work as well.
- **An email you ask for opens faster, and Bob stops there.** Jev now picks the entry of a list that you mean, in mail, notes, chats and files. Bob used to start a search for an email that was in view, and could open others after the right one.
- **Bob knows what an app's other windows hold.** With an email open in a window of its own, "Close the search bar" and "Search for the invoice" now go to the main window, where the search is. Bob knew the other windows by their titles only, looked for the search in the email and gave up.
- **Word and Excel are quicker to work in.** Bob needed up to a second to read a Word window and now needs about a quarter of that. It no longer asks for the marks of the ruler, nor for thousands of empty cells in Excel.
- **Bob looks again while the model thinks.** An email shows its head first and its text a moment later. Bob no longer judges a window by its first look.
- A menu that is still open no longer keeps Bob from choosing a menu command. An app that is still starting is waited for. A question right after other work is answered from the window. A swear word or a noted laugh before a command no longer sends the command to the planning model.

## 2.426.13 — 2026-12-28

- **Links to a project**: opening a link to a project this machine does not have now says "That project is not available on this machine" and the app starts normally. Before, it showed "Project not found", sent an error report and stopped starting halfway, so Alerts was missing from the left bar and the project list was not kept up to date.

## 2.426.12 — 2026-12-28

- Conversations Bob creates now launch with the harness and Full Auto routing scope matching the subscription pool assigned to that project (mandatory cluster pool, project, workspace, or default pool) just like a user-opened conversation, fixing "Routing skipped: no candidate available" when Pi has no sign-in for the project.

## 2.426.11 — 2026-12-28

- **Automations**: downloading an automation's effective settings when its saved pool is gone from this machine, for example because the pool was deleted, now tells you to choose another pool. It used to fail with a server error and send an error report.

## 2.426.10 — 2026-12-28

- **Routing configurations**: a configuration saved while Opus 5.5 or Sonnet 5.5 was current can be saved again. Those releases are retired, and a level still set to one now saves as its family ("opus", "sonnet"), which runs the newest release, as saved defaults and pools already do. Before, every save of that configuration, even a new name, failed with "claude-opus-5-5 is not allowed for automatic routing".

## 2.426.9 — 2026-12-28

- **Sidebar conversations** can now hide Done conversations using the Projects view menu. Done conversations show a checkmark when visible.

## 2.426.8 — 2026-12-28

- **Control panel**: when the machine that reads a project's costs is restarting or away, a change you ask for there, such as "Read everything now" or saving the settings, now only shows a warning that the machine did not answer. It used to send an error report too.

## 2.426.7 — 2026-12-28

- **Editing an automation's queued prompt no longer blocks the conversation.** When you rewrite a prompt that an automation queued, it now runs as your own message without the automation's automatic replies. Before, it kept the automation's auto-reply settings without the automation's owner, failed with "Scheduled auto responder creator is missing" every time it was tried, and held up the queue.

## 2.426.6 — 2026-12-28

- One of Joint Bob's own tests, about a node that comes back and asks its peers what changed, failed on a clean test database: the file sync take-over step reads a projects table that the test never created. The test creates that table before its engine starts now, as a real node has it.

## 2.426.5 — 2026-12-28

- **Control panel**: when the machine that reads a project's costs is restarting or away, a view that asks it something now shows a warning that it did not answer. It used to show an error and send an error report.

## 2.426.4 — 2026-12-28

- **A conversation's secrets follow it to another machine.** When a conversation comes to run on another of your machines, whether you move it there or start it there, the secrets attached to it on this machine are given to that machine at once. Before, they reached it only when this machine restarted or the other one came back online.

## 2.426.3 — 2026-12-28

- **A secret attached to a conversation reaches the machine that runs it.** Attach one from any of your machines and the machine that runs the conversation is given it at once, so its agent can use it. When that machine cannot be reached or does not have the secret, nothing is attached and the panel names the machine and the reason, instead of showing success. Attachments made earlier this way are given again as soon as that machine is heard from.
- **Agents can see website sign-ins.** A website login attached to a conversation now appears in the agent's secret list with its site, so the agent knows it can sign in there. Before, the list left it out and agents answered that the credentials were not attached.

## 2.426.2 — 2026-12-28

- **Bob auto takes security questions more seriously.** Questions that need logs, audit or cloud records, such as whether there was suspicious access, what someone did or how something leaked, are now treated as troubleshooting and go to a stronger model. Before, short questions of this kind were often answered by the quickest model.

## 2.426.1 — 2026-12-27

- Skip the worktree baseline when uploading files to AgentCore.

## 2.426.0 — 2026-12-27

- **Bob Master learns an app when you ask for it.** Say **Learn this app** or **Learn Keynote**, or choose the app in **Settings → Bob Master → What Bob has learned** and press **Learn**. Bob goes through the app's panels, tabs, menus and settings, remembers what each of them holds, and closes them again. This takes up to two minutes and works in apps Bob Master has never seen.
- **It knows where things are.** When a request needs something that is out of view, Bob Master goes straight to its panel or tab. It used to open one after the other until it came up. Six everyday jobs in an app made for the test took 18 seconds after learning and 34 before, and one more of them got done. Bob Master also keeps where things are while it works for you, in apps and on websites.
- **Learning changes nothing of yours.** In an app with documents Bob Master works in a new, empty one of its own and throws it away afterwards. It types nothing, and it presses nothing that sends, deletes, prints, saves or buys. A click anywhere stops it, and so does **Stop**: it closes what it opened and ends.
- **See and remove it.** **What Bob has learned** also lists where the controls of an app are, one line for each panel, tab or menu.

## 2.425.1 — 2026-12-27

- **"Go to etsy.com and search for …" stays on that website.** When you gave a website's address, began with "open Chrome and …" or said "take me to …", Bob Master opened the website and then put a Google search in its place. It now searches on the website you named. Where it knows the website's own search, as on Amazon or Wikipedia, the results open at once. On any other website it works in the page. "Search Google for …" still goes to Google. On Trello, Notion, Dropbox and Instagram only the front page opened, and the search was left out: it is made there now.
- **The same after an app, a folder or your email.** "Show me Notes and look for …" and "open my downloads folder and search for …" search there now, and not on Google.
- **Fields with a list of their own.** A field for a city or an airport often takes only an entry of the list that opens under it. Bob Master now waits for that list and clicks the entry, as you would. Before, a flight search stayed without its destination, and Bob pressed Search again and again.
- **Fewer dead ends on websites.** When the model called a press a click, Bob asked it again and gave up after the third time. It does the press now, which also saves a second or two each time.

## 2.425.0 — 2026-12-27

- **OpenAI on the Control panel.** **Add accounts** offers OpenAI beside AWS. Paste an admin key of your organization or choose one from Secrets. The board shows what OpenAI billed by model, by kind of token and by project, today included, what it costs right now, and where the month is heading. It stands beside your AWS accounts, all together or each alone. Alerts, reports, the AI and Bob cover it too: costs that jump, new keys and admin keys, people and rights that are added, protection that is switched off, failed sign-ins, and a model nobody used before. Reading all this costs nothing at OpenAI.
- **A kill switch for each account.** Set it up in the account's settings: for AWS it deletes all IAM users, for OpenAI it revokes all API keys, and you name who stays. **Kill switch…** beside the account shows who would go and who stays before anything happens, and works only after you type the account's name. It locks everybody out first and deletes after that, shows how far it is, and says what is left and why. Everyone who gets the account's alerts hears how it ended. Only a person can use it: no alert, no schedule and not Bob. Roles, people who sign in through IAM Identity Center and the root user are not IAM users, so they stay.
- Alerts about the whole board say “Costs jumped to…”, since it can hold more than AWS now.
- An OpenAI admin key in Secrets is not marked as “Not attached”: the Control panel uses it as it is, and no agent needs it.

## 2.424.1 — 2026-12-27

- **Done works wherever sign-in ends.** After you signed in to a website for the agent, Done could refuse with “Return to the sign-in website” because the site had sent you on to another address, as Salesforce does after its sign-in. Done now hands the browser back to the agent from whatever page is open, as long as no sign-in form or check is left on it and the page has finished loading.

## 2.424.0 — 2026-12-27

- **Everything on the Control panel has its date and time, and can be dismissed.** That goes for alerts, anomalies, changes, what the AI found, its answers, and notices. What you dismiss is gone on all your devices, **Undo** brings it back, and the AI does not bring it up again unless something new happened. The Activity tab keeps everything.
- **All alerts are at the end of the left bar:** what the Control panel raised in any project, what the teams wait for, and what the system found wrong. A row with their number stays in view and leads to them. Each has its date and time, opens what it is about, and can be dismissed on that device.
- **A secret that was attached or deleted on one of your machines is so on the others too.** Before, a deleted entry could stay on the other machine, and an attachment made there did not arrive. A new secret now asks where agents can use it, and one that is attached to nothing says so.
- Names, marks and menus in the left bar line up.
- **Fixed:** choosing something in the left bar that opens the Control panel no longer closes it first.

## 2.423.0 — 2026-12-27

- When you report a bug, ask for a change, or ask Bob to start a conversation, Bob now creates and starts the coding conversation in the background (with an optional **Open** button) instead of asking you to copy a prompt into a new conversation, keeping you on your current page.

## 2.422.2 — 2026-12-27

- **Sharing a cluster no longer fails on a twin's assistant team project.** Saving sharing on one twin passed on the other twin's assistant team project with the rest of its projects, and the other twin refused the whole save with "Twin selection must contain only the owner's projects and workspaces". The twin now skips its own assistant team projects, which their team shares, and saves the rest.

## 2.422.1 — 2026-12-27

- **No long freeze while usage is counted.** Counting the cost of a long conversation saved all of its requests at once. On a Mac short of memory, a conversation with about 10,800 requests stopped the app for 15 seconds. They are saved 200 at a time now, and the app keeps answering in between.

## 2.422.0 — 2026-12-27

- **Ask Bob about anything on the Control panel.** Bob's hat stands beside every alert, anomaly, event, resource, account, service and report, and in the heading of every panel. It opens his chat about that one thing, in its project. He knows what the page knows about it, and the page makes room for his window. Ask what it means and he explains it. Say “fix it”, “look into this” or “close that port”, and he starts a conversation in the project that has the AWS keys of that account, looks first, and changes only what you asked for. After his advice, “yes, do it” is enough.
- **Change an alert in your own words.** The pencil beside an anomaly, a suspicion or an alert opens the alert behind it. Write what should be different, such as “not for the CI runners, and only from 2 dollars an hour”, and the form shows the alert as it would be. Nothing is saved until you press **Save**. You can also just tell Bob. Beside what the AI said, the pencil leads to what the AI pays attention to.
- **But not for** is new on alerts about cost jumps, unusual spending, suspicious activity, new resources and what is done in AWS. It leaves out people, resources, services, regions or addresses that you expect.
- Bob's window now opens over the Control panel also when his own page is behind it, and it keeps to the project of the page. On a phone his round button is there too.

## 2.421.1 — 2026-12-27

- **"Search my email for the invoices from October" finds them.** Bob Master typed all of that into Outlook's search, which knows words and no dates, and found hardly any. It now searches for the invoices, goes through the results, marks the ones from October and tells you which they are.
- **What is marked counts.** Say "combine them into one email to …" or "put these into a new folder", and Bob Master takes exactly the entries that are marked and starts at once, also when you marked them yourself. When you name other entries, it first lets go of everything else that is marked, so nothing goes along by mistake.
- **Quicker in the app you are in.** When a request is about the app you use for your email, your calendar or your tables and that app is in front already, Bob Master starts about two seconds sooner.
- **Fixes.** Bob Master stopped in the middle of the work when a small window closed by itself right after a button in it was pressed, such as the one for an advanced search. It goes on now. "Quit" goes on to the next unsaved document after your answer about the first one. When such a window closes on the way, you hear what was found or done, and not only that the window closed. News about prices or billing is no longer taken for an invoice.

## 2.421.0 — 2026-12-27

- **Workspaces are in the left bar.** Each is a heading with its own colour over its projects, and folds. The one you worked in last comes first. **Show more** adds its other projects where they are.
- **Recents** shows eight conversations, and up to twenty with **Show more**. Inside a project the last five stay above the project's own list.
- **Find a project or conversation** in the left bar looks in the names of your projects and the titles of their conversations as you type.
- The button beside **Projects** chooses what the list shows: by workspace or not, newest first or by name, or only what waits or runs.
- Every conversation, project and workspace in the left bar has a **⋮** menu, which the right button opens too. **Show more** under a project adds ten of its conversations, and **Open project** opens its whole list.

## 2.420.1 — 2026-12-26

- **2.420.0 could not be installed**, because GitHub could not build the Mac app of that version. This version has everything 2.420.0 lists below, with the build repaired.

## 2.420.0 — 2026-12-26

- **Bob Master learns how apps and websites work.** After a job that took some looking around, it notes what it found out there: which menu holds a setting, what has to be pressed first, what did nothing. The next job in that app or on that website takes fewer tries. It works in apps Bob Master has never seen, and nobody has to describe them to it.
- **See and remove what it learned.** **Settings → Bob Master → What Bob has learned** lists each app and website with the jobs Bob Master can do there again and its notes. **Remove** drops one of them, and **Forget** drops all of a place. Everything stays encrypted on your Mac, and what you typed is left out.
- **Any menu command, in your own words.** Bob Master reads all menus of the app in front with its first look and picks the command you mean, in any app: "I'd like a new game" in Chess, "make this bold" in a text. This takes about half a second. It used to open one menu after the other, and in an app it did not know it could give up on the way.
- **Jobs with many entries of a list.** "Search my email for the invoices from September and put them into one email to …" now works from start to finish, and so does "put the invoices from October into a new folder" in Finder. Bob Master goes through the whole list, also through what is out of view or loads later, marks every entry that fits, checks the marks, and then does the rest with all of them at once. It works out the way by itself, so other lists and other jobs go the same way. Say it in one sentence or bit by bit. Say "now compress that folder" or "the same for September" afterwards, and it does only that and nothing twice. It marks nothing before two separate readings of your dates agree, and an email it puts together stays unsent unless your own words ask for sending it.
- **A search of your email looks in all of it.** Outlook searches only the folder in front, so a search found nothing with **Drafts** open. Bob Master now has it search all mailboxes, and goes to the mail first when the calendar is open.
- **The right window.** When an app has several windows, Bob Master works in the one your request is about, and no longer in a small reminder that lies in front.
- **Fixes.** Each look at a window takes about a fifth less time. Emails that mention a credit card were left out of lists without a word: they are listed by sender, subject and date now, and Bob Master still does not read the rest. "Find my order" is no longer taken for buying something, and a harmless command such as "Compress" no longer waits for your yes. Bob Master no longer stops after the first step of a longer request, such as going to your mail.

## 2.419.8 — 2026-12-26

- **Conversations owned by another machine**: moving or copying such a conversation to another project, and deleting one of its messages, works again. The owning machine refused the request with “Unsupported signed runtime route”.

## 2.419.7 — 2026-12-26

- **Speed:** listings that start at the same time, such as every project's conversation list after a restart, now share one read of each Google Antigravity transcript. Before, each listing read and parsed every transcript that had not been read yet. On the homeserver that was 2,605 transcripts (960 MB) read once for every listing, which kept the app busy after a restart and froze it for 5.3 seconds. A transcript that changed is still read again at once, and a read that failed is tried again on the next listing.

## 2.419.6 — 2026-12-26

- **Relay**: a request with a malformed address, such as `//a:b`, no longer stops a machine that serves as a relay. It used to throw “Invalid URL” and the node exited.

## 2.419.5 — 2026-12-26

- **Flights with dates and travellers open with everything filled in.** **Find a nonstop flight to Rome in mid-May for two weeks, two adults and two children** opens the results on Google Flights at once, and Bob Master tells you how it read the dates. Before, it could get lost in the calendar of the page.
- **Bob Master no longer presses the same button again and again.** When a press leads back to the same view, it looks for another way, and at the third time it stops and tells you. On a page that showed an error it had pressed **Reload** forty times.
- Words you type while Bob Master works count like spoken ones: **Never mind** stops the work, an answer goes to its question, and anything else is added to the request. They were ignored before.
- **Open it here** opens the page you were looking at, and no longer the search that led to it.
- A website you name together with a browser opens at once. **Open the Wikipedia page about ferries in Chrome** took 7 seconds and now takes under 2.
- A web address you type opens as it is, however long it is. A long one with search words in it could end up as work in the page in front.
- Clearing the filters of a search is no deletion, so Bob Master no longer asks before it presses **Clear all filters**.

## 2.419.4 — 2026-12-26

- **AWS costs**: when the machine that reads a project's costs is restarting or away and a proxy or the relay in front of it answers instead, the page now says that machine did not answer and shows what it said last. It used to show “refused the request” as an error and send an error report.

## 2.419.3 — 2026-12-26

- **Closing with unsaved work.** When an app asks something before a window closes or before it quits, Bob Master passes the question on with the answers the app offers. Answer in your own words: **Don’t save it**, **Delete it**, **No** or **Cancel**. You can say it at once as well: **Close this window without saving**. Bob Master asks no second question, and **Cancel** leaves everything as it was.
- Your answer counts for the document the app asked about. When the app goes on to the next one, Bob Master asks you again, unless you said **none of them**.
- **A text that Bob Master wrote is no longer lost.** A new document that was closed right afterwards went away without a question, because the app had not noticed the text. Now the app asks whether to keep it.
- Short answers go to the app’s question and no longer to its menus. **No** could choose **Revert To → No Document**.
- **And this one too** after closing a window closes exactly one more. **Don’t save it** leaves the next window alone when the first one is gone already.
- **Cancel** or **Stop** while nothing is running touches no window. It could close the one in front.
- A request for a new text opens one document. It could open two and write into both.

## 2.419.2 — 2026-12-25

- **Shorter waits for the model.** Google’s live model at times says its answer aloud instead of giving it, and Bob Master listened for up to 27 seconds. Now it asks the next model on your key as well and takes the answer that comes first. In apps that draw their own window it does so after two and a half seconds in any case.
- **Done means done in such apps.** Before Bob Master reports a longer job as done, it looks at the window once more as somebody who does not know what was tried. It had reported a house in Blender where only cones stood.
- When the window changes in the middle of a row of moves, Bob Master goes on with the ones that were left. **Push the wing back a little bit** could move the walls twice and leave the roof behind.
- **Turn the view a bit** ends after a few steps, and **More** goes on from there. It could turn for minutes.

## 2.419.1 — 2026-12-25

- **Blender works on a Mac.** We have now tried **Build a small house**, **Make the house bigger and add a new wing**, **Add a yard and a sidewalk**, **Push the wing back a little bit** and **Add a mailbox** there. Blender heeds a key held with **Shift**, a click or a typed word only when it comes the way it does from a real keyboard and mouse. Before, it took **Shift+A** for a plain **A**, missed clicks on its own questions and kept only the first letter of a word.
- The same goes for every app that draws its own window: keys, clicks and words arrive as if you had pressed and typed them.
- Asked for colours in Blender, Bob Master says that it cannot choose them yet. It used to hit another button and report the colours as done.

## 2.419.0 — 2026-12-25

- **Bob Master works in apps that draw their own window**, such as slicers for 3D printing, 3D programs and film editors. macOS says next to nothing about what such a window shows, and Bob Master used to give up there. Now it looks at the window the way you do, clicks, drags, presses keys and fills in numbers, several moves at a time, and looks again. Try **Slice the plate**, **Set the layer height to 0.12** or **Go back to the prepare tab** in Bambu Studio. This needs a planning model that reads pictures, such as Gemini 4 Live or GPT Realtime.
- In Blender, Bob Master knows the keys that add, name, move, size and turn simple objects, for requests such as **Build a small house**. We have tried this with Blender on Linux, not yet on a Mac.
- When the app asks something your request does not settle, such as whether to save or to change a number, Bob Master passes the question on to you. Answer it with what to press: **Press Adjust**.
- In such an app, Bob Master checks what the window shows before it says that something is done.
- Bob Master sees windows sharply on a screen without Retina, and reads small print in windows as wide as a large screen. The planning model used to get them at half their size in the corner of an empty picture.
- **Printing asks first.** Bob Master asks before it presses **Print**, and you can allow printing for good.
- **Bob Master changes settings of your Mac.** Say **Turn on dark mode** or **Make the pointer bigger**. The right page of System Settings opens, Bob Master asks once, and then makes the change there. **How much memory does this Mac have?** and **How much free space is left on my disk?** are answered from their pages without a question. Pages that hold passwords, privacy, users or your Apple Account stay yours, and so do those that can lock you out or let someone else in: Bob Master opens them and leaves the rest to you.
- After you say no to one of its questions, Bob Master still knows what you had asked for, so your next words can go on from there.
- **Two jobs in one sentence are both done.** **Open the Wi-Fi settings and then open my calendar** used to open only the calendar.
- **Rename this document to Budget** and **Call this file Summer plans** use the app’s own **Rename** command. When the name is taken, Bob Master asks you what to do.
- **Open GitHub and show me the open pull requests** goes to that list at once.
- **Show me the preview** stays in the app you are in when that app has a preview. It used to open Apple’s Preview.
- **Open Safari** while Bob Master works in another app no longer throws that work off. When it needs the keyboard or the mouse there again, it brings its app back.
- Bob Master no longer stops with **Bob Master stopped waiting for Joint Bob** on a Mac where its memory uses a connection or pool. Its helper had started Joint Bob’s own background work and was busy with it for up to half a minute.
- Joint Bob’s own tests on a Mac no longer bring a window forward that takes your keyboard.

## 2.418.0 — 2026-12-25

- The left bar takes less room and needs fewer clicks. **Home**, **Projects**, **Inbox**, **Automations**, **Control panel** and **More** sit two in a line, and **New** is a button beside the name.
- **Recents** shows the five conversations you opened last, in every project, and stays in the bar on every page.
- **Projects** in the left bar unfold in place: each shows its newest conversations, one click away, a **+** for a new conversation and, when its AWS costs are followed, what it spent this month, which opens its Control panel. That takes the place of the list under **Control panel**. **All** opens the whole list of projects, with its search and filters.
- A conversation you had just opened could disappear from Recents again. It stays now.
- **More** opens beside the left bar, not over it.

## 2.417.0 — 2026-12-25

- **Control panel** is the new name of Control plane, and it has a place of its own in the left bar, before any project's AWS costs are followed too. One click opens it, on the phone from the menu, and the search and Bob know it by that name.
- **Choose the project on the page.** Its name at the top lists all your projects, first those whose costs are followed, with what they spent this month. What you typed for one project is still there when you come back to it.
- **Choose which machine runs a project's Control panel.** Under **Runs on** you pick the machine that reads AWS, such as a server that is always on. You look at the costs, change them and are told of alerts on your own machine all the same.
- **Move to** another machine takes the accounts, the budget, the alerts, the planned reports and the panels along, and what Joint Bob had made in AWS for alerts within seconds is cleaned up behind it.
- The machine can also be somebody else's in your cluster. You use the access keys there that are meant for the project; its AWS role, its AWS CLI profiles and its Telegram groups stay with its admin. Its switch for automations from other machines, in **Settings → Node**, decides whether you may.
- **Several AWS accounts, each with its own key, in one go.** The page first offers the access keys that are attached to the project or its workspace, which are ticked already, and those shared with its cluster. Your other keys, the machine's AWS CLI profiles and its own role are under **Others on** the machine. A key you have just added shows without reloading the app.
- **A deleted key no longer blocks the page.** Nothing could be saved as long as one account still used a key that was gone. Now you choose a new key for it, which takes the place of the old one, and the account keeps its settings and its history.
- In Safari, a project chosen under **Control panel** in the left bar opens its page. The page closed again at once.
- When you add an AWS account, you no longer get alerts about what was done in it before. It is still listed under **Anomalies**.
- People who sign in to an app of yours through Amazon Cognito are no longer told as someone unknown who acts in your AWS account.
- When lists of what runs could not be read, the page says of what, such as SageMaker, and that something can be missing.

## 2.416.0 — 2026-12-25

- **Control plane** is in the left bar, under **Automations**: every project whose AWS costs are followed, on this machine or on another one with this version, with what it spent this month. One click opens its page. The amount turns amber when the project is over its budget or AWS could not be read. What was called AWS costs in the project's menu, in Settings and on the page is now called Control plane.
- **Recents** is in the left bar, under **More**: the conversations you opened last, in every project. **All** opens the whole list, with its search and pins.
- A project's list in the left bar has more room: the agents that start a conversation sit beside the project's name, the filters start closed and take less space when they are open, and **Review together**, **+ Worktree** and the worktrees share one line. Finished sub-agent steps show under the open conversation only.
- On a phone, the Projects page, a conversation's menu and the AI-DLC workspace page are laid out again. **Pin** and **Unpin** are in a project's **⋮** menu, and **Delete conversation** is the last row of a conversation's menu.

## 2.415.4 — 2026-12-25

- **Fewer freezes when an agent starts a turn:** every turn wrote a new 30-day sign-in token for automation conversation titles and for MCP servers into the node's database on the main thread, after clearing out the expired ones. The Mac had about 90,000 title tokens and froze for 5.5 seconds there. A conversation now keeps these tokens for a day, as it already does for background tasks.

## 2.415.3 — 2026-12-25

- **AWS costs**: saving the settings or testing access when an account still uses an AWS access key that was deleted from Secrets, or that you may not use, now says so and asks you to choose other credentials for that account, as a warning. It used to show “Secret account not found” as an error and send an error report. Other refusals of the AWS costs page, such as settings changed somewhere else in the meantime, are warnings now too.

## 2.415.2 — 2026-12-25

- **A waiting message whose attached file is gone now runs:** a message that waited in a conversation's queue while its attached file was removed, such as the full payload a webhook saves, failed with "ENOENT: no such file or directory, realpath …" each time the queue tried it, and the conversation's later messages waited behind it. It now runs without the file and tells the agent which file is no longer there.

## 2.415.1 — 2026-12-25

- **Update** now shows why a node cannot update yet, such as an automation that is still working, as a warning. It used to show an error and send an error report for a refusal that is expected.

## 2.415.0 — 2026-12-25

- **Bob Master draws on your screen.** Say **Draw a sailing boat on my desktop**, and the drawing appears above all windows, one part after the other, starting a second or two after your words. **Make the boat bigger** and **Erase the sun** change it, and **Erase that** takes it away. **Circle the total on this page** draws around what you see. Your clicks go through, and you can go on with something else meanwhile.
- **Dictate into a message.** Say **Compose a new email. The subject will be lunch on Friday. The body will say, hi Dana, are we still on for Friday?** The email opens, gets its subject and fills with your words while you speak, without a planning model. New paragraphs, an address such as **dana at boats dot example** and **Send it** work the same way, and **Compose a new email to Dana Levi** enters the name. Sending still asks you first.
- **Make it shorter**, **Add a title** and **Put it into Spanish** now change any text Bob Master wrote for you: in a document, a note or a message, also one you dictated. That used to work in emails only.
- **Your calendar goes to the day you name.** **Go to the week of the 14th** and **What do I have on Wednesday?** turn Outlook, Apple Calendar or Google Calendar there at once, with the calendar's own commands. A model used to look for the week in a picture of the window and could go back and forth for half a minute.
- **My calendar** and **my email** mean the app or the website you use for them. **In the calendar** used to open the Calendar app of macOS even when Bob Master knew that yours is in Outlook.
- **Remember that my brother’s birthday is on the ninth of May** is kept, and the answer says what is remembered now. Ask **When is my brother’s birthday?** and the answer comes from memory, where a web search used to open. **Remember that** right after you said something keeps that, and **Forget my brother’s birthday** removes it.
- **Continue** goes on with the last request where it ended, and **Try again** starts it once more. Both used to reach the music player.
- **Open a new Safari window with the Work profile** takes a moment instead of a search through the menus. After Bob Master opened a link from a message, **Open it here** opens that page in the browser window in front.
- **Send it** presses the Send button of the message in front, after the usual question. A model used to look for the button first and could press the text field instead.
- **Ask about the window in front.** **Is this ready to print?**, **What do I have on Monday?** and **What does Dana want?** get an answer from what the window shows in one to two seconds, also in apps that show Bob Master nothing but their picture. For **What do I have on Monday?** it used to turn the calendar on to other days.
- **Google’s limit no longer stops the work.** When the Gemini Live models refuse, Google’s quick text models on the same key go on. Requests used to wait for up to a minute or end there. A key on Google’s free tier reaches the limit after about four decisions a minute, and the settings now say what turning on billing changes.
- Dictation also works in the message of a web page, such as Gmail, in Safari and Chrome.
- A slider goes to the number you name in one step.
- When a Gemini Live model gives an answer that cannot be used, the next one on your key answers. The reply used to be lost with an error.

## 2.414.3 — 2026-12-25

- Asking for a project file whose path is in a folder this machine may not read, such as another machine's `/root` home, now gives a clean “File not found” or the matching copy on this machine. It used to end the request with an unexpected server error.

## 2.414.2 — 2026-12-25

- A project file path that contains a null byte now gets a clear “File path is invalid” answer. It used to end the request with an unexpected server error.

## 2.414.1 — 2026-12-25

- **Model routing:** Claude Haiku 4.5 is no longer offered for new conversations or picked by Bob Auto, because Haiku 5.5 replaces it. Existing conversations can still resume, and Kiro keeps its own Haiku 4.5.

## 2.414.0 — 2026-12-25

- **Talk on while Bob Master works.** Say **Open Chess and put it on the left half**, **Minimize Chess**, **Turn it down** or **Close Notes** while he writes a long text, and it is done at once beside that work, which goes on. Most of these take effect within half a second of your words. They used to end the work or to wait until it was over. A remark such as **that looks nice** no longer interrupts him either. This needs TypeSafe Jev as the decision provider.
- Another request in the middle of work goes first, and the work goes on afterwards when you still want it.
- Commands about windows need no model any more and work in many more wordings: **Make the Safari window just the left half of the display**, **Minimize Chess and bring Dictionary up to full size**, **Close Notes and Numbers**.
- **Close Chess** closes Chess and nothing else. When Bob Master had misheard the name, he closed whichever window was in front. Now he knows the open app a word sounds like, and when no name fits he leaves the window alone and asks which one you mean.
- When your Google AI Studio key reaches its limit per minute, Bob Master says that he waits, and goes on by himself after some seconds. He used to end the work with an error. He also sends less with each look at a window, so the limit comes later.
- Letters, stories and other texts of more than 4,000 characters are written in full. They used to end with “I could not work out the next step here”.
- Bob Master uses the commands an app offers for one item, such as **Archive** for a chat or **Accept** for a meeting, and he reads the menu of an item in a fraction of the time.
- With Gemini 4 Live each look at a window takes about a quarter less time, and work in a window ends sooner once your request is done.
- When one of several quick commands fails, the others are still carried out. An app that is open without a window shows one when you open it.
- When Bob Master does not know how to go on, he asks you what to do and the conversation stays open. He used to stop with messages such as “The model returned an unsupported action”.

## 2.413.0 — 2026-12-25

- Security: files of a project can no longer be opened without signing in. Since 19 December, someone who could reach the machine and knew a file's address could read it. Update every machine, first those that can be reached from the internet.
- Pictures in conversations and files show again.
- The left side is one flat bar: **New**, **Home**, **Inbox**, **Projects**, **Automations** and **More**, with your conversations or projects under them, one line each. **More** holds Dashboards, Assistants, Costs and what was behind **⋯**. Recent projects and teams are on Home.
- The details of a conversation sit beside it and never cover it. When the window is too narrow for everything, the left bar folds by itself. `[` folds the bar and `]` shows or hides the details.
- The details panel and the bar above a conversation are calmer: plain headings, one line of figures, and no frames around the buttons.
- Message bubbles, the conversation list and the projects list have a cleaner layout, and a row's menu no longer moves its title.
- On a phone, the Projects and Bob pages are laid out again so nothing is cut off or overlaps.

## 2.412.5 — 2026-12-24

- **Split into phases with AI** in an automation now says beside the button when the agent that does it has no model it can run, and that you can choose another agent in **Settings → System AI**. It used to show "Model not found" as an error message and send an error report.

## 2.412.4 — 2026-12-24

- An open team chat refreshes by itself again. Since 2.374.5, when its live updates dropped, it showed no new messages until they came back or you opened the team again.

## 2.412.3 — 2026-12-24

- When the model that works on your screen for Bob does not answer in time, Bob now says so in the chat and you can ask again. The request used to fail with "Internal Server Error".
- An unexpected error in Bob, automations, teams, assistants or AI-DLC now shows what went wrong, and its error report names the request that failed. These parts of the app used to answer with a bare "Internal Server Error".

## 2.412.2 — 2026-12-24

- What a team needs from you, such as a sign-in or a key, now opens that team when you tap it under **Needs you**. It used to show "Conversation not found". It also no longer offers **Answer**, **Push it on**, **Snooze**, **Done**, **Reply** or the conversation menu, which could do nothing there.

## 2.412.1 — 2026-12-24

- Bob's floating settings submenus (Models, Behavior, Memory) now take the full floating window with a **Back to chat** bar and Esc-to-close, eliminating overlap with the chat composer underneath, keeping tabs on one line, and stacking Behavior controls cleanly.

## 2.412.0 — 2026-12-24

- Added a **Clear pending** bar in Bob's chat window (and `POST /api/control-center/bob/dismiss-pending`) to clear all pending Bob notifications at once and reset the waiting badge while leaving active Guardian approvals untouched.

## 2.411.1 — 2026-12-24

- Bob Auto now resolves a project's mandatory cluster subscription pool first (local or remote), fixing "This project requires its cluster subscription pool; the automation selected a different pool" errors.
- Moving between projects (sidebar, conversations, AWS costs, or Bob's picker) now immediately switches Bob's floating chat and LLM context to that project's own history, and background Control Center refreshes no longer reset the floating filter.
- Hid stray mobile back and Teams buttons from Bob's floating header.

## 2.411.0 — 2026-12-24

- Bob defaults to **Bob Auto** with the active project's subscription pool (with automatic failover) for Assistant, UI operator, and Memory, and preserves the project on every reply so replies never vanish.
- Switching the project picker in Bob's floating chat clears the view and loads that project's own chat history, and a new **Clear** button in the header clears the current chat.
- Redesigned the floating Bob header into a clean aligned icon row, clarified the "Bob sees" screen label, and simplified Bob's model dropdowns to one-click picks.

## 2.410.3 — 2026-12-24

- When no account of a subscription pool can run Bob's model, Bob now says so in the chat, with a button that opens his settings. He used to fail with "No signed-in models for this profile", and your message came back to the box.

## 2.410.2 — 2026-12-24

- **Test** in Bob's model settings, and in Bob Master's, says that a model does not answer in its own line only. It also used to show an error message and send an error report.

## 2.410.1 — 2026-12-24

- **Remember that I like window seats on planes** works again when Claude keeps Bob Master’s memory. With plugins that bring tool servers, Claude first started every one of them, and Bob Master stopped after 20 seconds with “The model took too long to answer”. Now it takes about five seconds.
- macOS no longer reports “Support Ending for Intel-based Apps” for Bob Master. Bob Master itself runs on Apple silicon. The Intel programs were tool servers that Claude started for him and had no use for.
- Everything else Joint Bob asks Claude without tools, such as a name for a conversation, no longer waits for tool servers either.
- When Claude may only read files, as in Bob’s answers in the control center, it no longer gets the tools of your MCP servers.
- A tool you switch off with **/tools** in a Claude conversation stays on the list, so you can switch it on again. It used to disappear after the next message.

## 2.410.0 — 2026-12-24

- **Joint Bob opens again.** Version 2.409.0 stayed at its start screen, because the dialog that sets up AI-DLC for a whole workspace had been lost from the page. The dialog is back, and a check before every release now looks for this.
- Bob answers in the chat again after he has worked on the page for you. In 2.409.0 that answer went to the background updates.
- **Email the top ten videos to Dana, use my Outlook** opens an email that is written already, with a subject and all ten links, and then enters the name. In Outlook that took under four seconds. Bob Master used to try the name again and again before it wrote anything, and **… using Outlook** left the links out.
- Bob Master types a name like you would, so the app offers the people it knows. When several come up, it asks which one you mean: say **The first one**, a family name, a company or **None of them**. When nobody comes up, it writes the rest and asks who it is for.
- **An email that is ready takes more words.** Say **Only the first five**, **Make it shorter**, **Add that I’ll call tomorrow**, **Change the subject**, **Send it to Tom instead** or **Forget about the recipient**, and about three seconds later the email is that way. Bob Master changes only the text he wrote, keeps every link, and leaves alone what you wrote or changed yourself. It used to begin anew, or to look for something to forget in its memory.
- You can say such a wish together with your answer when Bob Master asks who is meant: **The second one, and make it shorter**.
- Words that go on with your last request are recognized far more often, also while Bob Master is at work: **Clear the text**, **Add a title**, **Remove the recipient**. **Put it in Notes instead** goes on in the app you name.
- When you name no mail app, the one you have open takes the email. Apple Mail used to get it, even when it was closed.
- A text goes into Outlook at once and no longer letter by letter.
- Sentences that end in “team”, “project” or “conversation”, such as **Email the report to the team**, are carried out. They used to open a search in Joint Bob.
- The links Bob Master took stay with it for the whole talk, also after you stopped or corrected it.
- Ask for a part, such as **Email Dana just the first three**, and only that part goes into the email. **Email me …** goes to your own address when the mail app shows it. Bob Master makes up no address and no link.
- Bob Master watches each key it types arrive and types a lost one again. A busy app could swallow a few characters of a text.
- **Forget it** and **Never mind** end a request at once.
- A way Bob Master learned in an app no longer slows down your other requests there.
- **Bob Master compares websites in one request.** Ask **What does a wooden clock cost on Amazon and on Etsy?** and it searches one website after the other, reads both and tells you what they show. It used to stop after the first one.
- Questions about a page get their answer in a few seconds: **Read me the headlines of the BBC**, **What’s the cheapest one here?** Bob Master reads the page and answers. It used to look for the answer in the menus and stories of the page first.
- The browser you name is where a page opens, and the page you have open there is left alone. **Open the BBC in Safari** could type the address into a search box of the page in front.
- Bob Master wakes a browser that sleeps in the background, waits for a page that is slow to come up, and neither stops it nor opens it a second time.
- **Open the first one** works in shops that show each of their goods in a new tab, such as Etsy. Bob Master used to look at the new tab before anything was in it, and pressed something else.
- Bob Master writes tables. **Look up the population of the five biggest cities in Europe and make a table in Excel** reads the figures on a page, and **Make a spreadsheet with the planets and their distance from the sun** needs no page. The table is saved in Downloads as a workbook of its own and opens in the app you name. Such a request used to end with links or with an error in Excel.
- Bob Master does what you ask for and does not only answer: **Convert 70 kilos to pounds and write it down** gets written down.
- A sentence you dictate goes into a document or note of its own when the one in front already holds a text.
- A website Bob Master does not know opens by its name when you ask for something there, such as **Take a look at the BBC and tell me the top three headlines**.
- When Google’s Gemini Live says nothing, the next model is asked after four seconds and the first answer counts.

## 2.409.0 — 2026-12-24

- Added full in-window Settings, Memory, and Learned UI Flows directly inside Bob's floating chat window.
- Split Bob's models into configurable Decision, UI Operator (supporting Google Realtime, OpenAI Realtime, and any configured LLM), Assistant LLM, and Memory roles, inheriting Bob Master defaults for admins and enforcing account permissions for non-admins.
- Expanded Bob's UI operator to click, type, choose, scroll, read, and submit across Joint Bob with built-in and automatically learned flows, pausing only for dangerous or uncertain actions.
- Expanded Bob's live status awareness to cover running conversations, background tasks, cluster nodes, browser sessions, automations, worktrees, assistants, teams, and system alerts, with inline recovery when a saved model is unavailable.

## 2.408.0 — 2026-12-24

- **AWS costs** follows several AWS accounts of a project on one page. Tick the access keys, AWS CLI profiles and the machine's own role you want, or paste IAM roles to take, and add them all at once. The buttons above the page choose which accounts it is about, and an alert or a report can be about some of them.
- Costs no longer wait for AWS's bill. Joint Bob calculates them from what runs, what is used and AWS's prices, model by model for Bedrock. Read the bill as well if you want AWS's own numbers; accounts you follow already go on doing so.
- What somebody starts shows with its price within seconds, not half a minute. Lightsail machines and Bedrock AgentCore are counted too.
- An alert when the cost jumps: by the amount and the percent you choose, within the minutes you choose, with what grew and who started it.
- An alert when the first GPU machine starts, when somebody tries to start one, when a role is created, and when a Bedrock API key is made. What a person does by hand is told each time.
- Choose the events you want to be told of from a list, or name any other that CloudTrail records.
- Set how often each account is read, from every 10 seconds to once a day, and how often the page is refreshed.
- An alert stays on the page until you close it, and the **Alerts** tab says how long after it happened you were told.
- When the network fails for a moment, what runs in AWS no longer looks as if it had stopped and started again.
- Fewer false alarms: what a role has done for weeks is not told as its first time when CloudTrail's older events are read late, or when the role's machines come and go. In the first two days of an account, a busy hour is not unusual spending.
- The **Anomalies** tab says at once when events begin to come within seconds. It could go on saying one to three minutes.
- **Set up again**, for alerts within seconds, works however soon you press it. Pressed too early, it did nothing.

## 2.407.0 — 2026-12-24

- AI-DLC can work across a workspace. Choose its projects from the workspace's header, and Joint Bob creates an orchestrator project whose repository holds the shared settings, specs and conversations.
- A new conversation in one of those projects covers them all: each gets a worktree of its own, and its changes are committed to its own repository. **Only this project, as usual** keeps a conversation to one.
- At hand off, the conversation creates a parent task and one task per changed project, where that project's automations pick it up.

## 2.406.3 — 2026-12-24

- Claude uses the same model everywhere. A default, pool choice, scheduled prompt or conversation saved on an old release, such as Opus 5.5 or Sonnet 5.5, now runs on that family's current release (Opus 5.6, Sonnet 5.6). Before, new conversations still opened on Opus 5.5 after Opus 5.6 came out.
- The Claude model list shows version numbers in every project. A project whose Claude account was not signed in showed "Opus" and "Sonnet" without a version, so the list changed from one project to the next.
- When Bob Auto cannot reach any signed-in Claude account for a project, the message now says so and where to choose a Claude sign-in or pool. It used to say only "no candidate available".

## 2.406.2 — 2026-12-24

- Opening **Costs** no longer stops the rest of the app on a machine with a lot of saved usage. The page asked for all its parts at once and again every 15 seconds, and on a Mac each round froze the whole app for longer than the page waited, so it showed "The request timed out" and sent error reports for as long as it stayed open. The app now answers everything else between two parts, reads a month a day at a time, and skips what nobody waits for any more. The page leaves a longer pause after a slow round.

## 2.406.1 — 2026-12-24

- The home page no longer shows an error, and no longer sends an error report, when a busy machine takes too long to say which of its twins are online. The twins show as unknown until the next check.

## 2.406.0 — 2026-12-24

- **AWS costs** can tell you what is suspicious in the account within seconds. Switch on **Tell me within seconds** in its settings, under Security. Joint Bob then makes a rule and a queue in each region of your AWS account, and a CloudTrail trail if none records everything yet, for about $1 to $2 a month. When you switch it off, all of it is deleted again. Without it, you know after one to three minutes instead of four to five.
- Each new thing has an alert of its own: a second port somebody opens, another user, another key. Until now only the first one of a day sent an alert, and the next ones showed on the page. Three of a kind within an hour are told together.
- Every user, access key and password that a person makes is told, and so is the first use of a region, which was missed.
- Reading the costs takes 5 to 10 seconds instead of up to 75, so what somebody starts shows with its price in about half a minute.
- A machine that gets another address from AWS is no longer reported as an unknown address.

## 2.405.1 — 2026-12-24

- **Bob Master acts while you speak.** It opens the app or the page as soon as you have named it, works out the rest while you finish the sentence, and goes on without a pause after your last word. What sends, deletes, buys or replaces something still waits for the whole request.
- Bob Master works in your browser again when another program on your Mac runs a hidden copy of that browser, such as an automated test. Every request for a web page ended with “Several copies are running” or “Open exactly one instance” until that program was gone.
- Answers of Gemini Live no longer get lost. One with an apostrophe in it never reached Bob Master, and some right plans were refused because they came in a slightly different form.
- What you can look up opens at once, without thinking: **How tall is the Eiffel Tower**, **Show me videos about dolphins**, **Open YouTube and find guitar lessons**. A new search gets a tab of its own, so the page you were reading stays open.
- **Find the ten top videos and put them in Excel** keeps to what you searched for just before. The topic used to get lost.
- **Write a short summary of this article in TextEdit** reads the page in front of you and then writes, in the app you name. Bob Master used to ask what to search for and how many links should go in the spreadsheet.
- A letter, a poem or a list gets a new document or note when the one in front already holds a text. Bob Master could write into that text, or over it.
- Bob Master understands words the way they are heard: “text edit” is TextEdit, “um” and “uh” count for nothing, and two requests without a full stop between them are still two.
- You do not have to name the app: **Start a timer for ten minutes** goes to Clock, **Make a note about the garden** to Notes, whichever app is in front. **Show me the stopwatch** works from anywhere.
- **Open Downloads**, **Open Documents** and **Open Desktop** no longer make your Mac ask whether Bob Master may read those folders.

## 2.404.0 — 2026-12-24

- Follow what a project costs in AWS. **AWS costs** in a project's menu shows the bill, the forecast for the month, the cost right now, a breakdown by service, region, account or tag, and who changed what.
- New instances and databases show their cost an hour within minutes, before AWS bills them. Unusual spending is found on its own.
- It also looks for what is suspicious in the account and tells you: a service or a region nobody used before, an unknown IP address, secrets or a database used in an unusual way, several new users or keys, failed sign-ins, protection switched off, things opened to the internet, and what GuardDuty found. The **Anomalies** tab has who did it, from where, and what the AI makes of it.
- Reading works with an access key from Secrets, the role of the EC2 instance Joint Bob runs on, or an AWS CLI profile, at the times you describe.
- An AI explains the costs, suggests what would save money and answers your questions about them.
- Set alerts on an amount, the forecast, the budget, a new resource, a change someone makes, or a question the AI answers. They reach you in Joint Bob, by push notification, ntfy or Telegram.
- Make cost reports when you need one or by a schedule, and choose which panels the page shows.

## 2.403.0 — 2026-12-24

- Joint Bob has a new look, in light and dark: calm greys, one quiet blue, larger titles, and pages that move softly when you go from one to another. The places of the app are always down the left side, and the Inbox and your projects open beside them. The other navigation layouts (dock, bar and tree) are gone.
- Bob floats over every page. Press his button, or `Escape` to put him away, and ask about what is on your screen or tell him what to do there: he opens pages and settings, chooses, types and presses for you. **Undo** takes back what he did. He asks first before he deletes something, sends a message or changes who has access.
- Talk with Bob. The sound-wave button beside **Send** starts a spoken conversation: he listens, answers aloud and listens again, and stops when you talk over him. It goes on while you move around the app.
- In a conversation, the steps an agent took fold into one line, **Show the work**.
- Automations open as a drawing of their flows on a computer, each with a link to its conversation, and as a list on a phone.
- **Settings → Cluster** is a plain list of your machines and clusters with the open one beside it. This machine has tabs for what it shares, with whom, and what others may do on it.
- **Settings → Learning**, **Account** and **Conversations** are laid out again, so each setting has its own row.
- A page you open while Joint Bob is still starting stays open. It used to be replaced by the start page.

## 2.402.2 — 2026-12-23

- Bob Master works at full speed with Google's Gemini Live as its planning model, for example when your OpenAI credits run out: answers that took up to 14 seconds now come in one to three. When one Gemini Live model reaches its limit per minute, another one goes on, where the work used to stop with an error. Choose it in **Settings → Bob Master → Planning**.
- Bob Master recognises more requests at once, where it used to think about them first, such as **Open the folder Holiday photos** in Finder or **Open the article about lighthouses** on Wikipedia.
- **Open the folder …** works in Finder wherever that folder lies in your home folder. Bob Master used to say it was done while Finder's **Go to Folder** box still stood open. It now asks your Mac where the folder is, goes there and tells you the place.
- Bob Master stops when what you asked for is done. After it had selected a file it sometimes opened it as well, and after it had closed a window it could go on and close the next one. When a window you name is not open, it says so and no longer switches between the open ones.
- Bob Master types into a search that a narrow window folds into a button, as Finder does, in one go. It used to look at the window three more times first. It also takes an entry of the suggestions below a search field, which some apps only give to a real click, and can press **Escape** to close a box or a list that is in the way. When an open dialog has switched a menu command off, it tells you so.
- Bob Master understands an answer of the planning model that comes in a slightly different form. Some requests ended with “The model returned an unsupported action.”
- Updates always bring the newest version. When two releases finished at nearly the same time, the older one could be offered.

## 2.402.1 — 2026-12-23

- Choose **Refresh from owner** on a shared dashboard to fetch the latest published results. The script stays on the owner's machine. If that machine is offline, the last successful snapshot stays visible. Dashboards that need your credentials still refresh locally.
- The owner can publish a project dashboard when a scheduled command succeeds. Automatic refresh is limited to the approved script version selected on that machine.

## 2.402.0 — 2026-12-23

- Bob Master works faster inside apps and web pages. It reads a large window, such as Outlook's, in about a quarter of the time, and fills in a form, types a sum or enters a search in one go, where it used to decide on every step by itself.
- Bob Master stops when your goal is reached. In some windows it used to go on: it pressed **Edit** on the contact it had just opened, or started the search again until it gave up.
- Bob Master works in windows it used to give up on with “Could not verify the app’s accessibility state”, such as those of Finder, Word, Activity Monitor and Dictionary, goes on in Finder after it has opened a folder for you, and sees the right window when two cover the same place. It also fills in forms whose fields have no name of their own: it reads the text beside or above them, as you do.
- Bob Master now sees and chooses the entries in the lists of Mac apps by their titles: a note, a message in Outlook, a file or a place in Finder's sidebar. It scrolls on by itself to what is further down in a list or a web page, always in the right direction, and **Scroll down** goes one page in a settings window, where it went to the very end.
- When an action does not work, or a window cannot be read in a picture, Bob Master looks for another way and goes on. It takes up to forty actions in one app (eight before) and no longer hands you a step it can do itself, such as opening a menu. Figures that change all the time, as in Activity Monitor, no longer stop it. It types what you search for, so apps such as Font Book now find it. The **Clear** key of a calculator no longer asks for your permission. **Clear History** still does.
- After a request that failed, Bob Master no longer answers that one again when you ask for something else in the same app. A sum or a question ends with its answer instead of a test report, a repeated test no longer says FAIL when it saw what it expected, and a test of many steps no longer ends without a result. Bob Master checks the number keys against the numbers you said before it presses them.
- A planning model that stalls, drops the line or returns a plan Bob Master cannot use is asked once more. On a slow network Bob Master waits longer for a connection, where every model used to look unreachable.
- When you click or sign in while Bob Master works in a window, it looks again before it goes on. What you typed or changed there stays.
- Bob Master learns from more of what you do: the work that links go into, such as a new email, requests of more than eight actions, and what you say about yourself in a request that fails on the way.
- Lists of links: when fewer results fit than you asked for, Bob Master saves those and says how many it found. One video without a view count no longer takes the counts out of the whole table, and the links no longer end in two drafts.
- Joint Bob opens Bob Master again from the new release after an update, once you have not used it for two minutes. Until now the old release went on until you opened it from Settings.
- Joint Bob starts right away again on a Mac. Since 2.397.0 it first waited up to 15 seconds for the list of certificates your Mac trusts.

## 2.401.1 — 2026-12-23

- In a project dashboard, **Close PR on GitHub** opens the pull request’s closing controls in a new tab. You decide whether to close it on GitHub.

## 2.401.0 — 2026-12-23

- **Review and reply from project dashboards.** Open a GitHub issue or pull request, read the question, discussion, reviews and changed files, then choose a GitHub account to answer. Joint Bob checks for changes before sending. The shared dashboard never receives credentials or replies.

## 2.400.1 — 2026-12-23

- **Shared secrets arrive on a busy machine:** receiving secrets from another machine failed with "database is locked", and sent an error report, when something else on this machine saved at the same moment. It now waits its turn.

## 2.400.0 — 2026-12-23

- Every source AI-DLC works with has its own tool, place and account: code, tasks, CI pipelines, errors and deployments. For example, code on your own GitLab, tasks in Jira, builds in Jenkins and errors in Sentry. They are together in one step, **Tools & accounts**.
- Tasks follow the code host: choosing GitLab for the code also chooses GitLab Issues, until you pick another tool. A project whose remote is at GitLab starts with GitLab.
- A new **AWS updates** step shows which version of AWS's AI-DLC you use and the newest one, updates it, or keeps a project on one version. Joint Bob looks for new versions daily and tells you in the control center, or installs them by itself if you ask for that.
- AI-DLC files of a project that is set up are no longer offered for deletion as leftovers.

## 2.399.0 — 2026-12-23

- A webhook's address can be read again: **Show address** on the automation's **Trigger** tab. The machine keeps it encrypted with its own key. An address made before this version shows after the next call to it, or once you paste it under **Use an old address**.

## 2.398.0 — 2026-12-23

- A webhook automation can take back an address you already have: paste it under **Use an old address** on its **Trigger** tab. A service that already calls that address, for example after you deleted and recreated the automation, needs no change.

## 2.397.0 — 2026-12-23

- AI-DLC works with your own GitLab server. The first step shows which server each saved GitLab account signs in to, and the plan warns when the project is on another one.
- Webhooks on your own GitLab can use this machine's private address, so no public address or relay is needed when both are on one network.
- A GitLab installed under a path, such as `/gitlab`, and a full project address in **Repository** are read correctly.
- Joint Bob trusts the certificate authorities your operating system trusts, and says so plainly when a certificate or server cannot be reached.

## 2.396.1 — 2026-12-23

- A browser tab that crashes no longer sends a "Browser login detection failed" error report at every status check. The agent using the tab is still told that it crashed.

## 2.396.0 — 2026-12-23

- AI-DLC shows a plan before it does anything: every automation it would create, change or delete, every webhook and every repository file. **Save** is now **Review plan…**, then **Approve and apply**.
- Whether the chosen account may create each webhook is checked on the plan, before you approve, with the reason when it may not. A fine-grained GitHub token that does not reveal its right to write is shown as unchecked.
- **Create the webhook for me** now refuses before changing anything when the webhook cannot be created.

## 2.395.1 — 2026-12-23

- **Model routing:** Claude Opus 5.5, Sonnet 5.5 and GPT-6.2 Astra are no longer offered as separate model choices now that their successors are out. Kiro keeps its 5.5 and 6.2 Astra models.

## 2.395.0 — 2026-12-23

- The AI-DLC wizard has a **Your automations** step that brings the automations a project already has into the process, so AI-DLC does not create new ones for the same jobs. Several automations can share a job, and importing never changes them.
- Duplicates are found by what an automation is told to do, read by the decision model in **Settings → System AI**, not by its name. Each match shows how sure it is.
- For the jobs none of your automations does, choose once: AI-DLC creates them, or they stay off.
- The wizard warns when an imported automation that builds tasks does not mention the label AI-DLC hands tasks over with.

## 2.394.1 — 2026-12-23

- The AI-DLC Automations step no longer goes blank while a notification channel is half filled in. It shows the automations and says what is missing.
- The planning depth is explained where you choose it, and conversations managed with AI-DLC are now told to use it.
- Focus rings in the AI-DLC wizard are no longer cut off at the left edge.

## 2.394.0 — 2026-12-23

- AI-DLC works with the automations a project already has. The wizard reads them from every machine and, for each job, lets you choose AI-DLC, your own automation or nobody. One whose name fits a job is chosen for you. AI-DLC never changes or deletes an automation it did not create.
- Each AI-DLC automation can start from a webhook or on a schedule, and you can switch both ways.
- Joint Bob creates the GitHub and GitLab webhooks for you when the chosen account may and the machine has a public address or a relay. Otherwise the wizard shows the address and where to add it.
- An address stays as it is until its automation has to listen somewhere else. If one automation cannot be changed, for example because it is running, the others are still saved and the wizard says which one to save again.
- **Read from repo** only reads the file. Nothing changes until you save, so it can no longer add a second automation for a job that already has one.
- GitHub’s test call to a new webhook is answered and no longer starts a run. It contains the webhook’s own secret address.
- Choose what makes the AI start a task: a label, a status or an assignee.
- The accounts step explains what each account is for, and notifications go to a channel you choose: ntfy, Telegram, Slack or another way.
- The Automations screen tells project, AI-DLC and general automations apart, with a filter for each.

## 2.393.4 — 2026-12-23

- **Model routing:** Simple questions that Bob Auto sends to Claude Haiku now run at medium reasoning instead of low, so it stops less often before checking (14 of 71 judged turns fell short).

## 2.393.3 — 2026-12-22

- Stopping a cancelled AgentCore run no longer leaves the worker waiting indefinitely if its connection closes before the process reports an exit. Temporary disconnections still reconnect.

## 2.393.2 — 2026-12-22

- Automation worktrees and project sync now take turns fetching from the same repository. Different repositories can still fetch in parallel.
- Scheduled commands can look up attached accounts and load initialized settings while SQLite is busy. New indexes shorten conversation cleanup and queued prompt maintenance.

## 2.393.1 — 2026-12-22

- Updated Hono to 4.13.26 to fix URL handling in its AWS Lambda adapters.

- Bob Master retries a stalled OpenAI Realtime plan once after eight seconds. Cancelling the request stops the retry.
- When you name a browser and a search site, Bob Master can open the site while you continue speaking. It waits for the full request before submitting the search.

## 2.393.0 — 2026-12-22

- AI-DLC automations are no longer tied to GitHub. Choose the code host (GitHub, GitLab or Other) and, separately, the task tool (GitHub Issues, GitLab Issues, Jira, Trello, Linear or Other) in the wizard’s new first step.
- Each webhook automation shows where to add its address. Webhook addresses now pass the check Trello makes before it uses one; a relay needs this update too.
- Automatic merging still works only on GitHub. Elsewhere you merge every approved change yourself.

## 2.392.1 — 2026-12-22

- AI-DLC setup: the notice about existing AI-DLC files is now its own first step, so it no longer covers the other steps.

## 2.392.0 — 2026-12-22

- AI-DLC: run a project’s feature work as a planned process built on awslabs/aidlc-workflows. Set it up for a new or existing project from the project’s menu → AI-DLC.
- New Conversation in an AI-DLC project has a “Manage this conversation with AI-DLC” box. The work is classified for you, you can change the type, and questions are fitted to the people taking part.
- The delivery automations are shown as When → what runs → Then, and you can edit their instructions and schedule. Connect each webhook automation to GitHub yourself.

## 2.391.4 — 2026-12-22

- Fixed OpenAI Realtime rejecting Bob Master requests and made provider errors visible during connection tests.
- Bob Master can add view counts in a new spreadsheet when you ask while the first one is saving. It keeps the destination and requested number of links.
- Bob Master keeps queued speech when you resume an interrupted task and can recover when the planner tries to collect the same text twice.
- Improved search result selection for spoken requests and added one retry when Gemini Live responds with audio alone.

## 2.391.3 — 2026-12-22

- Bob Auto now scores a newly released Claude model like the newest earlier release of the same family until it has its own scores. Before, a new release could move most Claude turns to the most expensive model.

## 2.391.2 — 2026-12-22

- Automatic updates now wait for automation agents to finish, including jobs still starting on AgentCore. Calls that arrive during installation stay queued and resume after the restart or a failed installation.

## 2.391.1 — 2026-12-21

- Fixed GitHub pull request links being broken when a saved numeric secret matched part of the pull request number.

## 2.391.0 — 2026-12-21

- Added Google Realtime (Gemini Live) as an optional planner and long-term memory model in Settings → Bob Master, and added Google AI Studio API keys in Settings → Secrets. Existing Google accounts with a Gemini or Google API key also appear.
- Improved structured responses and latency for OpenAI Realtime and Google Realtime planners by keeping a persistent local bridge worker running, reusing live model connections between turns, pre-warming connections at task start, and capping window screenshots before upload.
- Reduced wasted work inside apps by skipping extra screenshots after verified text entry and checking existing field edits before redrawing.
- Fixed live voice recognition stability when speech ends or a stream drops, and preserved spoken timing when a phrase stays open.
- Updated Bob Master settings copy to reflect browser window screenshots and current confirmation rules.
- Live Gemini Live API calls, Swift self-tests, and Mac automation fixture tests passed; full end-to-end runs in live Mac apps remain to be run.

## 2.390.2 — 2026-12-21

- Taking ownership of a conversation between twins can continue when a peer that does not own the conversation denies the ownership check. The current owner's approval and queue safety checks still apply.

## 2.390.1 — 2026-12-21

- Bob Master can open a flight search site while you’re still speaking. It uses Google Flights by default and keeps the trip details when you ask to switch sites.
- Bob checks the page again when controls take time to appear. It can move through a calendar without asking the planner about every month, and checks the window title when two windows overlap.
- The live flight test verified the origin and destination. Passenger counts, dates, filters and fares still need a full live check.

## 2.390.0 — 2026-12-21

- Bob Master can remember preferences such as your email app in an encrypted file on this Mac. Jev flags possible memories and the language model reviews them. Choose the model or turn memory off in Settings → Bob Master → Long-term memory. Ask Bob to change or forget a preference.
- When you interrupt a task with a correction like “Use Outlook instead,” Bob keeps the collected links and continues in the selected app. Bob checks for a new editor before writing and verifies the links in the draft.
- Bob can bring a named app or website forward while you’re speaking. It keeps earlier instructions when you correct a draft, including instructions to leave it unsent.
- Search filters on booking sites no longer require payment approval just because of the site name. Actual send, delete and purchase actions keep their approval checks.

## 2.389.1 — 2026-12-20

- AgentCore receives files attached after the workspace upload, including full webhook payloads, before the agent starts its turn.
- An active incident monitor can handle automation alerts without duplicate run notifications. Joint Bob resumes its own alerts if the monitor stops checking in. Separate delivery failures stay visible.

## 2.389.0 — 2026-12-20

- Ask Bob Master to point out a control, for example “In WhatsApp, point out the New Chat button.” Bob highlights it and leaves the click to you. You can also display a short note with “Show on screen: Review the recipient before writing.”
- On WhatsApp for Mac, Bob can search all chats or search within the open conversation. It checks what it entered and looks for a matching chat before opening one.
- Bob now keeps the destination when moving information between apps, checks which window closed and recognizes empty result lists. It can start preparing its next step while the current one runs.
- Google Flights workflows now accept both travel dates and preferences such as nonstop flights. Live flight searches, AliExpress navigation and WhatsApp drafting and sending remain unverified. In one Calculator retest, Bob entered an extra digit. Check calculations before relying on them.

## 2.388.2 — 2026-12-20

- Bob Master keeps both apps in a request like “In Calculator, test this sum and put the report in TextEdit.” You can also name the destination in a follow-up.
- After a web search, requests such as “write those prices in Excel” keep the subject you asked for. Requests for links still use the page’s results.

## 2.388.1 — 2026-12-20

- Bob Master keeps mismatch reports when you ask for steps. The report lists the controls Bob actually used.
- On a retest, Bob checks before starting the same sequence a second time. A result left on screen from an earlier test no longer counts as progress in the new test.
- When you ask Bob to test one app and write the report in another, Bob keeps the second app in the plan and reports the test result against the first app.

## 2.388.0 — 2026-12-20

- Bob Master can test a feature, show the expected and actual results, and quote the controls it saw. Ask it to retest after a fix, or explore a menu and describe how it works. A test report lists the steps Bob took.
- Bob can wait for a busy app after a press, reads windows whose buttons have no accessible subrole, and checks again when the active record changes.
- Links from a page now go into a mail, a note or a document as text, each with its title, its address, and the views and age the page showed. Before, they opened as a table in a text editor. This works in Gmail as well as in Outlook: **Search YouTube for canal boats, then put the top five links into a new Gmail message to dana@example.com** ends with the message written and not sent.
- An e-mail address or a person in a request no longer picks the app: **using my Outlook, and address it to dana@example.com** goes to Outlook.
- Bob Master takes the links of a page that is already open, the one it opened or the one you are looking at, without searching again: **Put the links on this page into a note**.
- View counts and ages are read from more layouts of a results page, and a link into the middle of a video no longer counts as a video. When the page shows no count for some links, Bob says so.
- Calendar entries in Outlook work: Bob sets the Mac's own date and time fields, opens an entry through the entry's own menu, goes through menus inside menus, lists an app's other windows and brings the right one forward, and closes a menu it left open.
- When several open tabs show the page Bob needs, it no longer asks which one: its own tab comes first, then a tab in view. A tab that stopped answering is loaded again, a tab that has just come forward is waited for, and a box the page opened, such as a new message in Gmail, is read before the rest of a long page.
- Bob no longer enters the same text twice and no longer reports a written draft as unfinished. The models are told which text a field already holds, a text read back from a web editor counts with the editor's own line break, and a request to write a message is done once the message is written, unsent.
- A sentence that goes on after a pause Bob took for its end starts the request again with the whole sentence, and what Bob already did for it is not done twice.
- Words that follow up on a page Bob opened, such as **which one is the cheapest**, are carried out on that page instead of starting a new search.
- An app that is busy for a moment is asked again instead of ending the request, and a window whose list moved between two looks no longer stops the work.
- Bob Master now learns flows on websites too. The way through a page is kept for its website and used only there. A learned flow serves as far as your words go: with no recipient named, it opens the new message and Bob goes on from there. It is also used inside a longer request, and things named after your words, such as a calendar entry, become places for new words.
- Built-in flows for 24 more websites, about 1,750 flows for more than 110 apps and websites in all: Facebook, Instagram, TikTok, Kayak, Skyscanner, Expedia, Tripadvisor, PayPal, Notion, Trello, Dropbox and more, with more flows for GitHub, eBay, AliExpress, LinkedIn, X, Gmail and Figma.

## 2.387.0 — 2026-12-20

- Bob Master no longer takes the words of a search from a fixed pattern. Jev reads which words you meant, and the planning model does when Jev is not sure: **Search YouTube for red shoes for me** searches for *red shoes*, **Search Google for a recipe for chocolate cake** keeps the whole recipe, and signs stay with their word, as in **C++ tutorials**. Nothing that takes words starts while you are still speaking.
- A flow that only opens a search field is no longer taken for the search itself: **Search for milk** with Finder in front used to open the field and type nothing. Finder now has a flow that searches files by words.
- Bob Master learns flows by itself. When it completes a request it had to work out in a window, the planning model names the job and the words that change, and Bob keeps its way through the window with places for those words. The next request of that kind, however you word it, goes the same way with the new words. The panel says what Bob learned, or why it kept nothing.
- Learned flows stay on this Mac, encrypted, under the node data directory. They are never added to the repository, a release or another machine. A learned flow holds no text that was typed, and it ends before text Bob composed, before Bob picks something listed in the window, and before anything that sends, deletes or pays.

## 2.386.0 — 2026-12-20

- Bob Master comes with built-in flows for more than 90 apps and websites, about 1,600 in all: Spotify, Apple Music, Excel, Word, PowerPoint, Outlook, Apple Mail, Gmail, Teams, Zoom, Slack, WhatsApp, Photos, Finder, Safari, Chrome, Bambu Studio, Onshape, Tinkercad, Joint Bob itself and more. A flow is something the app already offers: a menu command, a shortcut, a search typed into the app’s own search field, a link the app opens, or a page of a website. A request that matches one runs at once, without a model: **Play Miles Davis on Spotify**, **New sheet** with Excel in front, **Mute me** with Zoom in front, **Show the costs**. With Jev as the decision provider, other wordings find the same flows. When the app has no such command at that moment, Bob works in the window as before.
- A switch goes the way you say. For **Mute me**, **Hide the sidebar** or **Turn off shuffle**, Bob Master uses only a command the app titles for that way, such as **Mute Audio** or **Hide Sidebar**. Where an app has one command or one shortcut for both ways, Bob looks at the window first, which takes longer, so that **Mute me** never unmutes. **Toggle the sidebar** turns it over.
- No built-in flow sends, deletes or buys. Those stay with the work in the window and the questions it asks.
- **Play**, **Pause** and **Next song** press the Mac’s media keys and reach whatever is playing. **Open settings** with an app in front opens that app’s own settings.
- **Settings → Bob Master → Workflow library** names the apps with built-in flows, and a search shows what Bob does in an app. Each app is one topic file in `scripts/bob-master/flows/apps`.

## 2.385.0 — 2026-12-20

- Bob Master keeps the conversation. With Jev as the decision provider, words that correct, complete or answer the request before them are worked on together with that request, in the app or on the page it was about: after **Send an email to Dana**, **you misspelled it, try searching just for Dana** corrects the recipient and is no web search. A request that failed stays in the conversation with what Bob had done and why it stopped. The last four requests are kept until you stop Bob or quit it.
- Bob Master asks before it starts, not in the middle of the work. A request that asks to send, delete or buy something in its own words gets one question before Bob’s first action, such as **Allow sending for this request?**, and every action of that kind in the request then runs without another. **Always allow sending** and **Always allow deleting** stop the question for that kind. Buying and paying are asked about for each request. A browser tab never asks, whatever its title says: a tab with **Buy** in its title used to stop a request in the middle.
- When an app takes no notice of what Bob Master does through Accessibility, Bob falls back to the keyboard and the mouse. Text a field does not take is typed as keys, after a real click into the field when it takes no focus. The body of a new message in Outlook is such a field. A press that changes nothing gets one real click at the control’s place when a picture shows the window as it was. The click moves the pointer. Bob types nothing into a password field and sends no real click to a control that sends, deletes or pays.
- A planner that reads pictures also gets a picture of a browser window. macOS confirms an app that takes pictures of windows in a dialog of its own, so Bob takes one small picture when it opens, and that dialog comes then and not in the middle of a request. When Bob cannot take a picture, the decision’s line in **Inbox → Master Bob** says why. Pictures need Screen Recording access from **Bob → Permissions**.
- In Safari, Bob Master opens a page in the tab it already uses, as in Chrome, Edge and Brave. It used to open a new tab for every page there. Jev is told the website of the page in front in Safari too.
- A search that goes on to a further instruction, such as **Search for a graphics card and pick one that seems right**, is no longer run as one long web search. Jev searches for the thing itself, and the rest is done on the page that opens. A website counts only when you said its name, and **Open the browser** opens the browser this Mac opens pages in.

## 2.384.0 — 2026-12-19

- Open **Project knowledge** from the sidebar or project menu to browse rules by topic and review suggested merges and removals. Pinned rules stay protected, and changes require approval.
- Existing projects move to the shared knowledge format automatically when their owning node starts after the update. The migration links the topic index from `AGENTS.md` and preserves existing instructions, rules, pins, and proposals.

## 2.383.0 — 2026-12-19

- Bob Master works inside web pages. With a planning model and Accessibility access it reads the links, buttons and fields of the page in front in Chrome, Edge, Brave or Safari, presses them and types: **Open AliExpress and search for a phone case**, then **Add the first one to my cart**. A website Bob has no rule for opens by name. Bob decides one action at a time and looks at the page after each, for up to thirty actions. On a page whose address says it takes an order, such as /checkout, it asks before every press. It never types a password, a card number or a security code, and at a sign-in form it waits for you. The controls and text of that page go to your planning model. Real sites differ, so watch the first runs.
- With Jev as the decision provider and a page in front in Chrome, Edge or Brave, Jev is told the name of that page’s website and says whether your request is for that website. **Search for phone cases** in a shop is typed into the shop’s own search, and **Search for the weather** still goes to the web. Of 84 made-up requests, 39 of the 40 for the website were placed there and no other one. Nothing else of the address is sent.
- In Chrome, Edge and Brave, Bob Master opens a page in the tab it already uses: the tab in front when it shows the same site, shows no page yet, or is the tab Bob opened its last page in. It used to open a new tab for every page unless it had macOS Automation access. A page of yours on another site still gets a tab of its own. In Safari a page opens as before.
- What you say while Bob Master works inside an app is added to that work. Such words used to cancel the task, so an email asked for in two breaths ended as an empty draft. Bob now goes back to the same app with the earlier request and the new words together, and is told what it already did there. **Okay** or **um** lets the work go on, **no** or **wait** leaves it stopped, and a complete command of its own, such as **Open Notes**, replaces it.
- When your OpenAI account has no credit left, Bob Master says so and names the billing settings. It used to report that OpenAI Realtime rejected the request.

## 2.382.0 — 2026-12-19

- Bob Master can plan with **GPT Realtime 2.1 Mini**: choose it in Settings → Bob Master → Planning → OpenAI Realtime (API). It costs less than GPT Realtime 2.1. On our made-up test tasks a decision took the same time and it made more mistakes, so GPT Realtime 2.1 stays the default.
- Bob Master no longer stops with “The app did not confirm the action” when an app carries out a press and reports it as failed, as Outlook does for **New Mail**. Bob now goes by what the window shows after the press, and it no longer stops with “Could not verify the app’s accessibility state” while the app is busy with that action: it looks again for up to six seconds.
- Bob Master can type into a field that lies behind more than 160 other controls, such as the text of a draft in Outlook’s main window. It listed the first 160 controls only, so such a field was out of reach.
- A request that puts results into an app no longer asks “Name one app to open the table” because one of its words is also the last word of another app’s name. **Put them into an Excel spreadsheet and show the view counter** goes to Excel, also when **Desk View** is installed.
- With Jev as the decision provider, a search that names no website, such as **Search for the emails from Dana**, goes to the app in front when Jev reads it as a search inside that app. Such a search often opened a web search instead.

## 2.381.1 — 2026-12-19

- Bob Master no longer says “The decision model could not verify the result” after it finished a task of several parts, such as an email with a recipient, a subject and a text. When Bob works without a picture of the window, the decision model still checks the result before Bob reports it, and now stops it only when it clearly sees that the request is not done. An unsure answer used to stop it too, and for a finished task of several parts the answer was usually unsure.
- A saved workflow that Bob repeats without the planning model is checked by the decision model again when Bob has a picture of the window; 2.381.0 skipped that check. As one part of a longer request, a saved workflow now goes to the planning model, which knows what follows in the other apps.

## 2.381.0 — 2026-12-19

- Bob Master asks less while it works inside an app. It asks before it presses a control whose name says it sends, deletes or buys, before an action the planning model marks as final, before it replaces a text a field already holds, before Return in a message box, before it presses a place it found only in a picture, before it reads mail and before it runs an Apple shortcut. Bob keeps the model's marks with a route it learns, so it asks again each time it repeats that route. Every other press, selection and typed text inside a window now runs at once. Say “stop”, press Control–Option–Escape or click in the app to halt it. On a Mac whose language is not English, Bob still asks before every press and every Return.
- With OpenAI Realtime as the planning model, each decision inside an app comes with a picture of that app's window, so the model sees what you see: it tells apart controls that share a name and can read a misheard name off the screen. Bob never takes a picture of a browser window. Allow Screen Recording once from Bob → Permissions → Let Bob read windows without labels. Without it Bob works from the controls alone. Bob opens the connection on your first words, and a decision takes about a second.
- One request can work in several apps, one after the other, as in “take the links from this sheet and put them into a new email in Outlook”. Bob keeps what it read in one app for the next, and types into a draft, a note or a document without replacing what is there.
- You no longer have to name an app that is open. “Write an email to Dana saying the build passed”, “add these links to my open draft” or “search YouTube for dogs and put the top ten in a spreadsheet” goes to the mail or spreadsheet app you have open. For that, the planning model is told the names of your open apps, without browsers. When no open app fits, Bob asks which one to use.
- “Put those links into a new email in Outlook” types the links into the email. Bob used to open a CSV file in an app that opens no table. The links stay available for the rest of the call.
- A spoken request ends when the recognizer closes its last phrase and no words follow. The loudness of the microphone no longer decides, so a quiet voice or a pause in the middle of a sentence does not cut a request short.
- Listen through OpenAI's live voice model: choose Settings → Bob Master → Speech recognition → OpenAI live voice model and an OpenAI secret. Words appear as you say them, and a request starts when the model hears a complete instruction. Your voice goes to OpenAI while Bob listens, OpenAI bills the open line by the minute, and the line rests after 15 seconds without words. If the line fails, Bob listens on this Mac for the rest of the call.
- While Bob works inside a window, only a click or a drag pauses it. Moving the pointer or scrolling no longer does.
- Bob reads windows it could not read before: an app built with web technology, such as a Safari web app, and a window with many controls, up to 160 of them in at most three seconds. Two controls with the same name are told apart by where they sit in the window.
- Experimental: with Jev as the decision provider, turn on “Let Jev look at the window Bob works in” to find a control without a label, such as an icon, in a picture of the window. Bob rings the place on the screen and asks before it presses there.
- Organize rules, a new button in the sidebar, reviews a project's rules against its conversations. It suggests merging a duplicate rule and removing a rule that was not used for the number of days you set, 90 unless you change it. Nothing changes until you approve a suggestion, and a rule you pin is never suggested or removed. The overnight cleanup now removes only old notes and proposals.

## 2.380.0 — 2026-12-19

- Bob Master starts on a long spoken request before you finish it. With Jev as the decision provider, each time you go on to a further instruction, at a word such as “and” or “then” or at the end of a sentence, Bob starts on the instructions before it while you keep speaking. In “open Chrome and search YouTube for dogs and put the top ten in Excel”, Chrome opens while you say the search and the results load while you say the rest.
- Only what opens or places something starts this way: an app, a page, a folder, a page of System Settings, the place or size of a window, the volume, or hiding an app. Anything that asks you first, quits or closes, works inside a window or needs the planning model waits for the whole request, which skips what is already done.
- If you change your mind in the middle of the sentence, the whole request decides what happens. What Bob already opened stays open.
- Inbox → Master Bob shows each part Bob started on while you were speaking, and when.

## 2.379.0 — 2026-12-19

- With Jev as the decision provider, Bob Master carries out standard Mac actions without waiting for the planning model, and the first one usually starts in about half a second. Place, size, minimize or close the window in front, go full screen, put two apps side by side, change or mute the volume, open a page of System Settings or a folder, and hide or quit an app. Say it in your own words, such as “put this on the left half” or “turn it down a little”.
- Jev decides one step at a time and Bob starts each step as soon as it is decided. When Jev is not sure, the planning model takes the rest and is told what was already done. A dictated request such as “open Chrome, search YouTube for dogs and put the top ten in Excel” is read as a search whose results go into the spreadsheet, not as work inside the app in front.
- In a conversation, Bob asks Jev at your pause, so a request that is safe to repeat starts before the pause is over.
- Bob Master answers in writing. The panel shows what it heard and its replies, and nothing is read aloud for now, so Bob never hears itself. “Read replies aloud” is switched off in Settings.
- Standard Mac actions take no question. Bob still asks before it presses a control, types or runs a shortcut. Quitting asks the app to quit, so an app with unsaved work still asks you. Bob does not lock, sleep, restart or shut down the Mac and does not empty the Trash.
- Bob Master prepares its planner while you are still speaking or typing, so the first action starts sooner.
- Call history counts the requests Jev read separately from those read by built-in rules and by the model.
- Return control hands the browser back to the agent after a redirect or a tab change, also when sign-in is not finished, and works when the viewer stream has dropped.

## 2.378.54 — 2026-12-18

- Open running conversations at the newest available message. Show existing progress together when the conversation opens, then stream new messages as they arrive.

## 2.378.53 — 2026-12-18

- Scheduled tasks and webhooks keep their original instructions when a long run resumes after a restart. The agent can check what already happened before continuing.
- Automation checks now include the GitHub event, pull request number and commit when available. Issue comments are distinguished from review decisions without exposing comment text.

## 2.378.52 — 2026-12-18

- Press Control–Option–R to record through pauses, press it again to review the transcript, then press Return to run it. Bob shows Paused during mouse takeover and keeps incoming audio between conversation turns.
- Prefer Apple’s on-device speech transcriber when installed to keep more of a command spoken through a distant microphone.
- Keep the requested browser and search terms when a spoken command names the browser, opens a site, then asks for the first results in a spreadsheet. You can say “put the top ten in Excel” without repeating “videos” or “links”.
- Count each video once across YouTube thumbnails, Shorts and watch links. For a request like “put the first five in Numbers”, keep the search order without sending titles to the planner.
- See how each request went in Inbox → Master Bob → Call history: what Bob heard and when it decided you had finished, whether a built-in rule or the model read the request and how long that took, every step, question and pause, and the reply. A turn that went wrong names what broke first. Speech Bob heard and did not act on is an entry of its own, and Problems only keeps the turns that failed or were interrupted.
- Say “scroll down”, “page up twice”, “go to the bottom of the page” or “more”, or name a command from the menus of the app in front, such as “new tab”, “zoom in” or “reload the page”. Bob runs these without a model in under a second. A typed command acts on the app you were working in.
- Bob no longer asks before it reads a window or a page in an app you allowed, scrolls, or saves the spreadsheet you asked for. Window and page text goes to your planning model without a question each time. Bob still asks before it presses a control, types or runs a shortcut, and the question now names the control and the app. A menu command you name runs at once unless its name says it sends, deletes or buys.
- A request no longer raises a macOS prompt for Screen Recording or browser tabs. Grant window reading and tab switching from Bob → Permissions. Without tab access, Bob opens the page in a new tab. When Bob Master opens without Accessibility or microphone access, its panel lists what is missing.
- In a conversation, answer Bob with a spoken yes or no. New words replace a task that waits for you, and a bare “okay” or “thank you” is ignored. A complete built-in command starts without waiting out the pause. The mouse pauses Bob only while it works inside a window.
- Open an app by its short name, as in “Excel” or “bring up my calculator”, and open several apps in one sentence. Bob finds Joint Bob projects and conversations when dictation mishears “Joint Bob”, and a short answer such as “voice” completes the question Bob asked.
- A model can ask for a YouTube or Google search with the words you said, and can open a place in Joint Bob by name. Planning through a Codex connection lists its models once per request.

## 2.378.51 — 2026-12-18

- Show Codex context usage and automatically compact conversations at the configured threshold.

## 2.378.50 — 2026-12-18

- Keep the signed Mac app across server-only updates and support a persistent Keychain signing identity for native updates. The Accessibility button opens System Settings even if access is already allowed.
- On macOS 26, use Apple’s local speech model when the selected language is installed. This mode only needs microphone permission for dictation.
- Use the stronger microphone channel and wait for the final transcript before acting. Measure quieter voices against the room noise. Conversation mode waits for a pause even when dictation stops updating mid-sentence.
- Say an installed app’s full name to switch to it, or ask for a Joint Bob settings section by name. Bob asks for a destination when it hears only the start of a request.
- Ask for popular videos first and name the spreadsheet columns in a second sentence. Bob keeps the topic, count and view ranking separate. When too few videos have loaded, Bob tries to scroll the verified YouTube results page.

## 2.378.49 — 2026-12-18

- Bring running apps forward and reuse matching websites. Bob checks the requested address again before switching tabs and pauses when the match is ambiguous.
- Use the visible, signed-in Joint Bob app on this Mac for workspace requests. Bob pauses if there is no local window ready to receive them.
- Keep a search waiting while you enable Accessibility. When Bob encounters a secure field during inspection, a click-through guide shows where to sign in.
- Ask for the newest videos in Excel or Numbers. Bob sorts the results it can date, includes their displayed upload ages and keeps the sort order when you reuse a workflow.

## 2.378.48 — 2026-12-18

- Say “Show the Joint Bob map” in Bob Master to browse the pages, Team views and settings available to your account.
- Find projects and conversations by name, open a team's memory and check current activity or recent automation failures. Joint Bob shows a choice when names overlap.
- Include older conversations in workspace searches and avoid scanning transcripts for project names.

## 2.378.47 — 2026-12-18

- Browse and search the Bob Master workflow library by app and tag. Completed workflows can teach this Mac how to reuse a control sequence with a different input.
- Use shared spreadsheet and field templates on any installation. Private app routes stay encrypted on this Mac. Each desktop input still needs confirmation.
- Keep search topics intact when they contain action words such as “make” or “write”.

## 2.378.46 — 2026-12-18

- Bob Master asks for fresh confirmation before each desktop input, shortcut or spreadsheet export. Saved workflows and older approvals cannot skip this check. Bob rechecks visible controls before acting.
- Spoken search requests can name the spreadsheet app before or after the results. Bob retains the type of content in web searches and recognizes spoken quantities after a browser launch.

## 2.378.45 — 2026-12-17

- Bob Master pauses when you take the mouse or a secure field appears during inspection. Resume checks the screen again.
- Export YouTube results to Excel with links and displayed view counts. Saved searches keep the sort order and columns when you change topics.
- Identify Bob Master by its menu bar icon and name. Native app commands can now fill an empty, unlabeled text area after approval.

## 2.378.44 — 2026-12-17

- Bob Master keeps the destination and count when you ask for a list of videos in a spreadsheet app.

## 2.378.43 — 2026-12-17

- Paste a command into Bob Master with Command-V or the Paste button.
- Save a search and spreadsheet export as one workflow. Run it again with a new topic. Bob checks current links, filters off-site ads from YouTube results and can select matching titles in one decision request.
- Reuse saved app controls for a repeated request with a different field value. Bob checks each control and requires evidence before confirming the result.

## 2.378.42 — 2026-12-17

- Bob Master keeps descriptive titles when a badge and title share a link. For a requested number of rows it sends numbered titles to the planner and checks the returned choices against the page.
- Spreadsheet commands understand spoken counts up to fifty, including “twenty-five”.
- When a button changes its name after a press, Bob includes its new label when checking the result.

## 2.378.41 — 2026-12-17

- Review new Bob Master conversations under Inbox → Master Bob. Calls are stored encrypted on this machine. Review actions, timing and errors, copy a turn or delete a call.
- Bob filters speaker feedback during spoken replies. Say “Bob, stop” or address Bob directly to interrupt. The panel shows the configured planner.
- OpenAI Realtime now uses structured function calls and accepts existing OpenAI secrets.
- Browser commands understand website names in context. Search and export a requested number of verified links to a spreadsheet in one command.

## 2.378.40 — 2026-12-17

- Bob Master can open apps, websites and Bob views as each complete action arrives from a streaming planner. Subscription connections and pools work without a Realtime key.
- Added an optional OpenAI Realtime text planner with a saved model and secret picker. Add the new OpenAI Realtime secret in Settings → Secrets. API billing is separate.

## 2.378.39 — 2026-12-17

- Bob Master routes more spoken app commands locally. Supported planners can return a complete plan before the stream closes. The panel shows which stage is waiting.
- Single commands allow a longer pause between phrases. Conversation mode keeps the shorter pause.
- Supported browsers expose native menu and button labels with approval. Page controls, window scans and address entry remain separate from these commands.
- Ask Bob to put links from page results into rows in a spreadsheet app. It previews the list before creating a new CSV in Downloads.

## 2.378.38 — 2026-12-17

- Stopped-turn errors show the reason first, with command output available in expandable details.
- Git commands in agent-run tests avoid recursively invoking the Git guard.

## 2.378.37 — 2026-12-17

- Bob Master keeps the search and reading request when you switch browsers mid-conversation. With approval, it can answer from accessible text on the requested page. It stops if the address does not match.
- Mac controls can use a separate Accessibility label for a text field. Bob uses section names to distinguish identical buttons and waits for delayed changes without repeating the click. Follow-up requests like “Press Export” stay in the active app.

## 2.378.36 — 2026-12-17

- Bob Master waits for microphone input before showing Live, reconnects a stalled microphone once and gives speech recognition time to finish the transcript.
- All supported Mac apps are enabled by default. You can say “Use Excel” without adding Microsoft Excel first. Turn off **Allow all supported Mac apps** to use a selected list. Approvals for sharing window contents and performing actions still apply.

## 2.378.35 — 2026-12-17

- Bob Master can read visible text locally on macOS 14 or later. When an app lacks a native control, Bob can ask to find a unique label visually and check its position before clicking.
- Saved workflows can reuse successful control sequences. Exact control requests can skip planning, and Ollama and OpenAI-compatible planners can stream desktop actions.
- A configured decision model can check whether the app shows the requested result. Bob asks before sharing recognized text.

## 2.378.34 — 2026-12-17

- Bob Master can work inside allowed Mac apps by inspecting their controls and menus, choosing one action at a time and checking the result. Saved tasks inspect the app again each time.
- Choose **Bob → Allow an app…** to add an app. Approve sharing its window text with your planning model separately from allowing an action.

## 2.378.33 — 2026-12-17

- Force ownership transfer can proceed when another machine refuses the ownership check. The controlling machine can still block the transfer.

## 2.378.32 — 2026-12-17

- Bob Master keeps the topic and browser across YouTube and Google search corrections and prepares the command handler while you speak.
- Choose **Always allow** for a specific action or inbox app. Clear those choices from the Bob menu.
- Outlook distinguishes denied Automation access from unavailable scripting. If inboxes are unavailable, Bob can ask to read visible Outlook rows through Accessibility.

## 2.378.31 — 2026-12-17

- Turn on Conversation in Bob Master to keep listening during replies and actions. Say “stop” to interrupt or “hang up” to end. Drag the panel by its handle or close it with ×.
- Open sites in named browsers, search Google and YouTube, run Apple Shortcuts with approval, and teach Bob a completed sequence by saying “Remember that as…” followed by its name.
- Check senders and subjects across scriptable Outlook and Apple Mail inboxes. Inbox results stay out of model history.
- Model tests show progress and results beside each button in Settings.

## 2.378.30 — 2026-12-17

- Bob Master opens YouTube and explicit web addresses in Safari by voice without waiting for a model. The overlay keeps your words visible as each action runs.
- Improved pause detection in background noise and added guidance when dictation captures no words.
- Opening Bob Master from Settings replaces an older running copy and confirms the companion version.

## 2.378.29 — 2026-12-17

- Bob Master opens a compact voice control from its shortcut, shows live dictation, and sends the command after a pause.
- Added the Bob Master icon in macOS and made browser launch commands, model timeouts, and companion errors clearer.

## 2.378.28 — 2026-12-17

- Bob Master lets you set reasoning effort for the selected model and use a saved Jev secret or the System AI selection.

## 2.378.27 — 2026-12-17

- Bob Master now picks models from saved connections and pools, explains its built-in commands, and offers a more compact Settings page.
- Fixed how Bob Master handles global shortcuts, and show registration conflicts in Settings.

## 2.378.26 — 2026-12-17

- Fixed an error when the Control Center project filter redraws the Automations Flow view.

## 2.378.25 — 2026-12-17

- Bundled the Bob Master companion for Apple Silicon and Intel Macs. Open it from Settings without Terminal or Xcode Command Line Tools.

## 2.378.24 — 2026-12-17

- Added Bob Master preview for macOS with a global voice and text panel, quick mute and stop, desktop app commands, saved workflows, and independently configured planning and decision models.
- Bob Auto now skips unavailable models when it chooses a fallback.
- Kept navigation tabs available on mobile and removed duplicate loading indicators.

## 2.378.23 — 2026-12-16

- Expose a project-scoped API for automation status, execution history and audited edits.

## 2.378.22 — 2026-12-16

- Clean up unused browser profiles daily and remove old localhost and disposable profiles.

## 2.378.21 — 2026-12-15

- AgentCore runs now receive the files, tools and skills attached to an automation. Queued webhooks keep the versions they accepted.
- AgentCore automations can use the secret account selector for accounts attached in the automation editor.
- An AgentCore automation can send a report to one linked Telegram group only when needed, then check the receipt using the same event key.

## 2.378.20 — 2026-12-15

- The conversation list labels a conversation "Attention required" when Bob's check finds it waiting for you, such as for credentials or a decision, instead of "Needs review". Hovering the label shows Bob's reason. Automation runs Bob finds waiting go under "Automations need you".

## 2.378.19 — 2026-12-15

- Isolated conversations have up to two minutes to open. Startup errors now distinguish a slow connection from a missing queue acknowledgement.
- Automation Flow shows a startup failure once and marks the affected phases as not started.

## 2.378.18 — 2026-12-15

- Automations now show in-app alerts for failed or interrupted runs and separate warnings for possible gaps. Use Review to open the run or Step alerts to mute them on this browser.
- Flow explains when a step required no action and how to check a suspected omission without repeating the work.

## 2.378.17 — 2026-12-15

- The Projects sidebar keeps empty workspaces in one expandable section and shows the names of assistant teams when available.

## 2.378.16 — 2026-12-15

- Release summary checks now recognize plain-English commit titles in deployment notes and account for incomplete evidence.

## 2.378.15 — 2026-12-15

- A worktree conversation that switches agents hands the new agent the whole conversation. When the agent before it had not answered, as when Bob Auto moves past a model that hit its usage limit, the switch found only transcripts in the project folder, so Claude's part of the conversation was left out and the new agent got only the last prompt. A shortened handoff also says which transcript holds the rest.

## 2.378.14 — 2026-12-15

- Automation Flow shows execution stage labels directly on each worker row. Successful scheduled commands show all three stages as completed.

## 2.378.13 — 2026-12-15

- When the model Bob Auto chose runs out of usage, such as Z.ai's weekly or monthly limit, the turn moves to the next model Bob Auto can use in the same pool instead of stopping with the 429 error.
- Bob Auto no longer picks a model that every account in its pool has used up, until that limit resets.

## 2.378.12 — 2026-12-15

- Automation reviews can distinguish cancelled GitHub workflows by name and check whether the event was complete.
- Reviewers now see the visible final answer without the internal goal completion marker.

## 2.378.11 — 2026-12-15

- Automation reviews retain completed fields from oversized GitHub events, recognize manual runs, and compare release summaries with selected commit subjects.
- Reviews skip routine agent instruction reads and request a corrected citation once when a quote cannot be found.

## 2.378.10 — 2026-12-15

- Assistant teams resume interrupted delegated work after planned updates. Telegram notices queued during shutdown are delivered after restart.

## 2.378.9 — 2026-12-15

- A conversation that switches to another agent inside a worktree stays in that worktree. Its later turns no longer run in the project folder after a reopen or restart, and it can merge its own worktree instead of being refused with "Only this worktree's conversation or creator may integrate it". Conversations switched earlier are repaired the next time they open.

## 2.378.8 — 2026-12-15

- Phase reviews now read webhook environment and pull request status even when worktree, cleanup or title instructions come first. Examples in task instructions are excluded.

## 2.378.7 — 2026-12-15

- Automation checks now retain opening checks and final results on long runs. They can use the webhook environment and pull request status without reading the entire payload.
- When one model finds a completed step and the other finds it unnecessary, the phase shows the assessment backed by a transcript quote. Conflicting reports of missed work still require verification.

## 2.378.6 — 2026-12-15

- After a restart, find the scheduled run's responder on the agent it switched to. This prevents false interruptions and unnecessary schedule pauses.

## 2.378.5 — 2026-12-15

- Show recovered automation runs as running and keep their history linked to the current session when the agent changes mid-turn.

## 2.378.4 — 2026-12-15

- Skip a duplicate GitHub delivery while the same automation is waiting or working on it, including when the queue resumes after a restart.

## 2.378.3 — 2026-12-15

- Keep automation runs attached to the right conversation and AgentCore executor when a model switch changes agents. Responders use the new agent's tools.
- Count recovered responders against the run limit and release their slots after repeated failures so queued work can proceed.
- Keep AgentCore connected while the executor prepares the worktree and starts Antigravity.

## 2.378.2 — 2026-12-15

- The Notes list no longer carries screenshot bytes: with 27 screenshot notes it was 8 MB, read every 5 seconds, and Safari reloaded the page for using too much memory. A note reads its images when it opens.

## 2.378.1 — 2026-12-15

- Restored scheduled Pi tasks that use ChatGPT and the OpenAI icon for native Codex.
- Show a warning when a busy profile cannot be deleted and explain when a team login cannot start a browser.
- Recognize insufficient provider balance as an exhausted quota.
- Updated test coverage for Codex, browser sessions, file sync and queued conversations.

## 2.378.0 — 2026-12-14

- Added reasons to automation phase checks. The decision model and a language model review recorded answers and tool results, distinguish valid early exits, and explain missing evidence or conflicting assessments.
- Added expandable explanations to run history. Evaluating an older run keeps its results in view.

## 2.377.2 — 2026-12-14

- Keep interrupted conversations pending until startup succeeds, so a failed update can roll back and resume them.

## 2.377.1 — 2026-12-14

- **Opening an automation shows a spinner at once and is faster:** clicking an automation in the list used to wait for the whole list to load again with nothing on screen, then showed a small "Loading" line and a half-empty form for a moment. The editor now opens right away with the automation's name and a spinner, and shows the form only once it is filled. The list also reads the machine's harnesses and models while it is on screen, so opening an automation within a minute no longer waits about two seconds for those checks.

## 2.377.0 — 2026-12-14

- Added clickable status counts and a status guide to Automations. The selected filter follows you between Table and Flow.
- Added editable descriptions beside each automation. Set them in Setup without changing instructions or commands.

## 2.376.8 — 2026-12-14

- **Codex no longer believes its session is read-only:** Joint Bob turns Codex's built-in tools off and runs its file and shell work through Joint Bob's own tools, which can write to the project or worktree, so Codex's own sandbox stays read-only. Codex still told the model that "the sandbox only permits reading files", and a Codex conversation could stop and ask for a writable worktree without trying a single write. That notice is now left out, and Codex's instructions say its Joint Bob tools can change files.

## 2.376.7 — 2026-12-14

- Fixed the running indicator getting cut off around avatars in the Automations table.
- Fixed phase names wrapping one letter at a time when the details panel opens. Narrow cards now show the phases below the worker.
- Separated failed runs and webhook deliveries from AI checks in Automation Flow. Orange marks a possible missed step and gray marks insufficient evidence. Select a worker to see its run status.

## 2.376.6 — 2026-12-14

- New AWS machines now install Joint Bob from the public releases repository. They used to fetch the installer from the old iliagerman repository, which stopped at 2.250.0.
- A pinned install now takes a release version, for example `JOINT_BOB_REF=v2.376.6` with that package's checksum. It used to download source from the old repository.

## 2.376.5 — 2026-12-14

- Fixed Claude conversations on a pool failing with "Model unavailable in this profile" when set to a specific model such as Opus 5.5. The pool only knew the short names Claude lists (Opus, Sonnet), so it turned down every Claude profile; it now runs the chosen model on them.

## 2.376.4 — 2026-12-14

- Fixed a team chief losing its team tools when a subscription pool moved its turn to another agent (for example from Pi to Antigravity after a usage limit). The chief answered that its tools were not loaded and could not delegate to another team; it now keeps every team tool on the agent that runs the turn.

## 2.376.3 — 2026-12-14

- Workspaces can reopen while a peer is offline. Cleanup still waits for every peer.
- Antigravity model discovery reports a sign-in failure only when the machine and all available profiles fail.

## 2.376.2 — 2026-12-14

- Fixed Codex conversations stopping for good after an update or restart. The interrupted turn failed with "ENOENT: no such file or directory, realpath …/codex:/…" instead of continuing; it now picks up where it stopped.
- Fixed agents' pushes to GitHub hanging on a Mac. Git asked the Mac's keychain for a GitHub password before using the conversation's GitHub account, and could wait there for minutes. The account's token now answers for GitHub; other Git hosts still use the machine's saved passwords.

## 2.376.1 — 2026-12-14

- Fixed the oversized circle beside automation names. The badge now shows the phase or stage count, with the plan version available on hover.

## 2.376.0 — 2026-12-14

- Added extra times to daily automations so one schedule can run at several local times and follow daylight saving changes.

## 2.375.0 — 2026-12-14

- Added automatic phases to Flow for existing and new automations. Agent jobs get detailed AI checkpoints in the background. Command jobs show execution stages without sending scripts to AI.
- Kept custom plans intact and added “Reset to automatic” in Setup.

## 2.374.5 — 2026-12-14

- Automations Flow now scrolls long lists without clipping worker names, statuses or buttons. Long instructions and phases wrap within their row.

## 2.374.4 — 2026-12-14

- **A Codex conversation runs on the pool's Codex account:** a Codex conversation left on Codex's default model went to Antigravity, even with a signed-in Codex account in its pool. The pool looked for a model named "default" in that account's model list, did not find one, skipped the account as unavailable, and moved on to the next agent. "Default" now means the account's first model, the same way Codex itself reads it.

## 2.374.3 — 2026-12-14

- **Choosing Claude or Codex no longer lands the conversation on Antigravity:** since 2.372.0, a pool assigned to a workspace also took the turns of agents it has no account for. In the personal workspace, the Personal pool (Pi and Antigravity accounts) took every Claude and Codex turn. With no Claude account in it, the turn went to its other members and ended on Antigravity, so whatever agent was picked, the conversation switched back to Antigravity. A pool now takes only the agents it has accounts for, as before 2.372.0. Adding a Claude account to the pool still brings Claude turns into it.
- **Antigravity's "Individual quota reached" reply counts as a used-up quota:** Antigravity reports a spent quota as an ordinary reply, so a pool counted it as an answer and stopped there. It is now a usage-limit failure with its reset time: the pool moves on to its next account, and the notice is not kept as the conversation's answer.

## 2.374.2 — 2026-12-14

- **Automatic model routing stays within each agent's model family:** Bob Auto and routing validation now restrict Antigravity to the Google model family (Gemini/Gemma and Antigravity default), Pi to current non-sunsetted Z.ai GLM models (blocking retired/sunsetted GLM releases such as GLM-5.3 and GLM-5-turbo as well as non-GLM providers), Codex to OpenAI models, and Claude to Anthropic models.

## 2.374.1 — 2026-12-14

- **Automations list updates immediately after saving in the editor:** saving an automation now refreshes the Control Center Automations list right away instead of waiting until the editor closes, eliminating a brief stale flash on back-navigation, and avoids redundant per-row schema checks when listing automations.

## 2.374.0 — 2026-12-14

- **Automations Flow view and worker characters:** the Control Center Automations tab now offers a Flow view alongside the Table view, showing each automation as a horizontal flow lane from its trigger through its worker portrait (Alex, Maya, or Jonah — auto-assigned or picked in the editor) and planned phases to its latest outcome. Clicking any worker opens a drill-down drawer with live running instances, recent executions, per-phase verdicts, and quick links to open the conversation or re-evaluate phases.
- **AI phase plans and decision-model evaluation:** in the automation editor's Setup tab, you can split an automation's instructions into ordered, verifiable phases with AI (or add and edit phases manually). Planned phases are passed as guidance when the automation runs, tracked conservatively while running, and checked by the decision model when a run finishes (`met`, `missed`, or `uncertain` with confidence).

## 2.373.2 — 2026-12-13

- **Team answers to Telegram stay readable:** the Splinter team's expenses answer reached the group as raw markdown — `+` bullets unconverted, `\*` escapes visible — and when Telegram refused the formatted message, the retry posted the whole source text as it was. Markdown conversion now also turns `+` lists into bullets and drops the backslash escapes, and a refused formatted message falls back to plain text with the markdown markers stripped (in both the personal chat and the team outbox). Telegram-sourced requests also tell the member its answer is one chat message — short, outcome in a few sentences — with any requested report as a file, so a chat message no longer carries the whole brief.

## 2.373.1 — 2026-12-13

- **A conversation switched to another agent before its first reply opens on every machine:** a conversation started in Codex and switched straight to Pi could show on some machines as the empty Codex conversation, and opening it failed with "Conversation not found" while it kept trying again. A machine that came by the Pi part of the conversation before the switch reached it wrote a copy without the link to the conversation, and that copy replaced the link wherever it went. The link is now kept, and a link that arrives late fills a missing one. Once after updating, each machine sends again the links it holds, so conversations already split this way (38 between Contigos, this Mac and the homeserver) join up again.
- Opening a conversation by its first, empty part, which is how those machines asked for it, now opens the part that holds the conversation. Before, it was refused, or opened the first agent again in an empty conversation.

## 2.373.0 — 2026-12-13

- **Automations can run in the cloud on AWS Bedrock AgentCore:** an automation's "Runs on" can be set to AgentCore (cloud) as well as this machine. The schedule, the conversation, the transcript and the sign-ins stay on your machine, and only the agent's process runs in the cloud, so the machine has to stay online while a run is going. Claude, Codex, Kiro, Antigravity and Pi can all run there. Where the agent accepts a model address (Claude, Codex, Pi), its model requests go through a proxy on your machine, so the real sign-in stays there. Commands the agent starts in the cloud appear in this machine's Tasks panel, with their output, and can be stopped from there. An AgentCore run needs a project with a git origin, always uses a fresh worktree, and brings its files back to your machine when it ends.
- The Alerts tab in Settings has an icon.

## 2.372.5 — 2026-12-13

- **Switching the harness now carries the conversation's other open windows along:** a harness switch migrated only the window that made the switch. Another window or tab that had the conversation open stayed on the old segment, its next message failed with "Conversation has continued in a newer segment", and the conversation looked broken — the only way to keep talking was to open a new conversation, which added an extra entry to the list (seen in the Contigos "review automatoins" conversation after switching Claude → Codex). Every open window of the conversation now follows the switch and can keep sending on the new segment. The handoff context is delivered to the new segment once, whichever window sends first.
## 2.372.4 — 2026-12-13

- **Safari can no longer get stuck on the splash screen when the app asks the server for something while it is still loading:** since 2.372.0, a request made by a module that loads together with the request code threw "Cannot access 'keptAnswers' before initialization" in Safari, and the app never started. 2.372.3 moved the one request that did this; the request code itself now works at any point while the app loads.

## 2.372.3 — 2026-12-13

- The app no longer fails to start with "Cannot access 'keptAnswers' before initialization". The version label now loads after the page's scripts have finished loading.

## 2.372.2 — 2026-12-13

- **A first load over a slow link sends less:** the app's files go out compressed with Brotli to browsers that accept it, about 16% smaller than gzip. A first load through the Contigos relay sent 1.24 MB gzipped at about 83 KB/s. Each file's Brotli copy is made in the background, so the first request for it still gets gzip and nothing waits.
- The app's offline copy was missing the two files added for model pools and delivery alerts in 2.372.0. They are back.

## 2.372.1 — 2026-12-13

- **Repeat page loads over a slow link are faster still:** after 2.372.0 a repeat load through the Contigos relay still took 3–7 s. The editor's files were checked again on every load and sent unzipped (696 KB, 176 KB zipped), and the browser found the page's ~200 modules one level of imports at a time, even from its own cache. The editor's files are now fingerprinted and zipped like the app's, and the page lists every module it imports up front, so the browser starts loading all of them at once.

## 2.372.0 — 2026-12-13

- **Pages load much faster over a slow link:** on every load the app page asked again for each of its ~250 script files, one wave of imports after another. A Mac reaching the Contigos relay at 30–120 KB/s waited 4–10 s for that on every load, and 54 s the first time. The page now names each script and stylesheet by a fingerprint of its content, and the browser keeps a fingerprinted file until its content changes. A new release downloads only the files it changed.
- **A team's page is sent compressed:** /teams pages went out unzipped, 372 KB instead of 75 KB.
- **A team's chat shows as soon as its conversation arrives:** it also waited for the team's proposals, automations and access requests, and stayed on "Loading the conversation…" while any of them was slow. Those lists now fill in when they arrive, and a list that does not answer keeps what it showed. A refresh that gets no answer within 45 s now says so and tries again; before, it could wait forever.
- **A list that has not changed is not downloaded again:** a page that reads the same list every few seconds now asks whether it changed, and gets an empty answer when it has not.
- The app's offline copy was missing two files added in 2.370.0. They are back.

## 2.371.0 — 2026-12-13

- Added named OpenAI Codex profiles to Connections. You can assign them to conversations and automations, group them in pools, and switch accounts automatically when a sign-in fails or a quota runs out.
- Included native Codex models in automatic model selection.

## 2.370.6 — 2026-12-13

- **An idle Codex conversation no longer flickers between connected and connecting:** every page that opened it restored its saved model settings, and Codex wrote them to the conversation's history again each time, even unchanged. The server took that write for a change made elsewhere and reopened the conversation for every open page, whose reconnect wrote the settings again, about every 2 seconds until a turn started. Codex now writes its settings only when they change.
- **Pushing to main no longer deploys to this Mac and the homeserver by itself:** each push restarted both machines. They now install a release from Settings → Updates, or by themselves while automatic updates are on. Set `JOINT_BOB_PUSH_DEPLOY=1` for a push that should deploy as before.

## 2.370.5 — 2026-12-13

- **Opening a Pi conversation no longer fails when your subscription choice is a Claude-only pool:** Pi runs no Claude models, so the pool served Pi nothing for Claude, and building the model list then looked up a Claude sign-in, found the pool choice and stopped with "Selected subscription pool requires pool-aware execution". A provider Pi offers no models for is now skipped before any sign-in lookup.

## 2.370.4 — 2026-12-13

- **Automatic model choice no longer picks Fable for small Claude tasks:** at level 4 (a small, contained change) Opus and Fable scored below Sonnet, and Bob auto takes the lowest score that still meets the level as the cheapest, so it chose Fable, the most expensive Claude model, for short edits and message drafts. Their level-4 scores now sit above Sonnet's, so Sonnet leads at levels 2, 4, 6 and 8, Haiku at level 1 and Opus at level 10.

## 2.370.3 — 2026-12-13

- **New worktrees are created faster:** the files of the commit a worktree starts from were read out of git again for every worktree. The first worktree made from a commit now keeps one copy of it, and every later one clones that copy in a single step. On a large project this saved about one to one and a half seconds per worktree. The kept copy is removed a day after it was made.

## 2.370.2 — 2026-12-12

- Conversation browsers start with a visible window on machines that have a desktop (a Mac, or Linux with an X11 or Wayland display). The browser is still Joint Bob's own Chromium with its own profiles, shown in the conversation viewer; the window is only where it draws. Set `JOINT_BOB_BROWSER_DISPLAY=headless` in `~/.joint-bob/env` to keep it hidden. A machine without a desktop, or with several people's accounts on it, stays headless.
- Ubuntu Server can run those browsers with a visible window too, without a desktop: install `xvfb` and `xauth`, set `JOINT_BOB_BROWSER_DISPLAY=virtual` in `~/.joint-bob/env`, and restart. Each browser then gets its own private virtual display, removed when the browser closes.
- A browser session that has not been used for 48 hours is removed, together with its stored downloads. Saved profiles and logins are kept; start the profile again to reopen it. Each machine cleans its own sessions.
- Joint Bob now prefers its own bundled Chromium over Chrome installed on the machine. It never used the machine's browser profiles, and still does not.

## 2.370.1 — 2026-12-12

- A machine no longer reports a crash while it shuts down. A phone or webhook page that the machine had just refused could still be waiting to close, and stopping the relay link then ended it with an error nothing was listening for. Such pages now close quietly, as connections between machines already did.

## 2.370.0 — 2026-12-12

- One conversation can no longer take a machine from Joint Bob. Agents and everything they start (shell commands, MCP servers, test runs, file copies) run at a lower CPU and disk priority than the app: macOS's utility class, or the lowest disk priority on Linux. Agents' commands already had the lowest CPU priority, but on macOS that does not cover the disk: one agent's copy of the data folder pushed the Mac's load to about 100. A type check of this project took about the same time in the lower class (11.6–12.8 s against 10.5–13.3 s).
- Conversation CPU and memory limits are on by default, at half the machine's cores and half its memory. Machines that never set them get these once; a limit someone set stays, and unticking one in Settings > Shell commands removes it.
- Pages opened through a relay no longer stall: a page's WebSockets and event streams have their own allowance per address (64) instead of taking the 32 request slots, so a few open pages behind one address no longer leave other requests waiting up to 30 seconds. A health check through the Contigos relay had taken 22 seconds.
- Open pages ask their server for much less. The board, the Inbox and the system messages are read when what runs changes, not on every read of the running list. Change notices refresh the running list, the conversation list and the board at most every 1.5–2 seconds; the first after a quiet spell is still answered at once. The browser sign-in check runs every 5 seconds instead of every 2 while a browser is open.
- A file picked and a screenshot pasted at the same moment in a message box both stay attached; one of them could disappear.

## 2.369.10 — 2026-12-12

- Fewer freezes on a Mac when worktrees come and go: Joint Bob no longer watches each worktree's transcript folder on its own, because the Claude and Pi transcript root it already watches covers them. On macOS, closing one of those watches held the server for about 5.5 seconds while the system rebuilt its file events. On 2026-12-12 the Mac froze this way several times an hour, each time a conversation list was opened after a worktree had gone.

## 2.369.9 — 2026-12-12

- Fewer restarts: a push to main now deploys only after main has been quiet for 15 minutes, the same rule the self-updater already keeps for releases. A push or merge during the wait is deployed instead, once. Before, every push restarted the machines at once: on 2026-12-12 the Mac restarted four times in 100 minutes. After each restart Joint Bob spent 10–15 minutes catching up, and opening a conversation then took up to 50 seconds.
- Shorter catch-up after a restart: the file-sync cleanup of old delete markers reads only the markers, through a new index. Before, it read every file record of each synced folder. One folder of 1.1 million records took 21 seconds with nothing to remove, and this was a third of the file-sync worker's time after a restart. The first start builds the index once, which takes about a minute on the Mac.

## 2.369.8 — 2026-12-12

- The remote browser sizes images to the viewer and skips stale frames instead of queuing them on slow connections. In a WebKit test at 8 Mbit/s and 50 ms round trip, click feedback dropped from about 3.4 seconds to 0.27 seconds.

## 2.369.7 — 2026-12-12

- A team turn stopped because its machine installed an update is now logged as a warning instead of sending an error report. On 2026-12-12 a team Chief's Claude turn on the Contigos node was stopped for an update and reported "Team chief turn failed Error: Joint Bob stopped Claude to install an update"; the person is still told the turn stopped.

## 2.369.6 — 2026-12-12

- Assistant Teams recovery checks for earlier provider retries only when a queued request could actually run. Previously it reread each team's assignment history for every completed request, adding load to the server that handles sign-in, the Inbox, and chat.

## 2.369.5 — 2026-12-12

- The remote browser shows manual drags while you move the mouse, so you can line up sliders without guessing where they will land. Closing the viewer releases a held mouse button.

## 2.369.4 — 2026-12-12

- A Pi turn whose message Guardian withholds now fails with Guardian's reason. Pi drops a withheld message without running a turn, and Joint Bob counted that as a finished turn. On 2026-12-12 Guardian could not check a team Chief's message on the homeserver because its model was unavailable, the turn "finished" with nothing in the conversation, and the team sent an error report saying "Team chief turn failed Error: Assistant response could not be confirmed." The turn now stops as a Guardian refusal, the same way it does for Claude, Codex and Kiro.

## 2.369.3 — 2026-12-12

- Browsers that conversations hold open close after two idle hours again, even when the machine restarts often. Before, a restart reopened each held browser and counted that as use, which gave it two more hours. On a day with releases more often than that, four headless Chromes stayed open on the Mac: about 40 processes and 4.8 GB of memory, for conversations idle 6 to 22 hours. A session now keeps when a person or an agent last used it, and a restart counts idle time from then.

## 2.369.2 — 2026-12-12

- Deleting a conversation that is open in a page no longer sends an error report. The delete closes the page's connection, but the machine keeps it until the page answers the close. A queued-message check that ran in that moment tried to open the conversation again and failed with "Prompt queue failed … ENOENT: no such file or directory" for the transcript the delete had just removed. It now stops when the conversation is gone.

## 2.369.1 — 2026-12-12

- A machine whose update job failed while another install of the same release went through now takes the next release as usual. On 2026-12-12 a deploy installed 2.368.39 on the homeserver while its own updater was installing it too. The updater's job lost the install lock and was recorded as failed, and a failed job kept automatic updates away for six hours. The homeserver stayed on 2.368.39, whose Settings page could not load for admins, while the fix and nine more releases came out. A failed job now holds updates back only while the machine runs an older version than the one that failed.

## 2.369.0 — 2026-12-12

- **Limits on automation runs:** each machine now runs at most 15 automation runs at once, and each automation runs 4 at once with up to 15 waiting in line. Both are set in Settings → Node and in an automation's Run tab. Runs over a limit wait their turn, including scheduled ones that used to be skipped while the last run was going, and they survive a restart.
- A webhook call that finds its automation's line full now gets a "too many requests" answer and the refusal is recorded in its history.

## 2.368.51 — 2026-12-12

- A page waiting for a machine that is restarting for an update now shows the connection notice when its own time limit runs out, not an error. The Home page's Clusters section gives its requests 15 s. A machine restarting for an update answered "starting, try again" for longer than that, and the page sent an error report saying "Could not complete GET /api/cluster/node: The request timed out."

## 2.368.50 — 2026-12-12

- A machine preparing an update now asks the page to try a write again shortly, as a starting machine does. The page's background push subscription after a reconnect no longer shows an error and sends an error report while the machine it reached is about to restart.

## 2.368.49 — 2026-12-12

- Bob messages sync again between your machines. A machine that already held a message under another of your account ids failed to store it a second time. With 2.368.48's error text, the Contigos machine named the cause: "UNIQUE constraint failed: control_center_bob_messages.id". That failure had refused every batch the Mac sent it since 2026-11-06: 5,398 events of Bob messages, review checks, conversation reviews, recents and a snooze. A message is now found by its id and updated in place.

## 2.368.48 — 2026-12-12

- Listing a project's worktrees checks its retired worktree records with one look at their folder, not one per record. The Contigos project on the Mac had 2,397 retired records beside 75 worktrees. They were checked on every listing and every opened conversation, which took 0.8 s of every 30 s.
- One event a machine cannot apply no longer blocks the rest of its batch. Each event a peer sends is now taken on its own. One that fails is answered with its reason, and the sender keeps that reason with the event's retries. Peers also send their error text with a refused request. Since 2026-11-06, 5,398 of the Mac's events had not reached the Contigos machine: Bob messages, review checks, conversation reviews, recents and a snooze. They were refused as a batch and retried every few minutes with no reason given.

## 2.368.47 — 2026-12-12

- The remote browser forwards manual mouse drags instead of selecting the viewer. Done explains when the website still needs sign-in or verification and keeps the browser paused.

## 2.368.46 — 2026-12-12

- Live updates in Assistant Teams no longer recheck every installed agent and model. Concurrent catalog requests from the same session share one check.

## 2.368.45 — 2026-12-12

- Listing a project's Pi conversations reads the Pi session folder setting once. It used to read it once for every working folder, and a project has one per worktree. Each read rebuilt every setting. On the Mac this took 0.5 s of every 30 s.

## 2.368.44 — 2026-12-12

- The project list no longer recomputes a busy project's usage after every model call. Each new or improved call is added to the saved totals for its project and conversation. A change in the list of sessions without usage now recounts only those sessions. Totals are still read in full when first needed, every ten minutes while calls keep arriving, and when Usage → Refresh is pressed. On the Mac, recomputing three projects of about 200,000 calls each took 1.6 s of every 30 s.

## 2.368.43 — 2026-12-12

- Sharing credentials with other machines checks for changes faster. Every 2–3 seconds, each machine's check read every credential assignment again, one conversation at a time. On the Mac that was 2,170 conversations. The rows are now read in one query, and the result is kept until they change.

## 2.368.42 — 2026-12-12

- **Conversation lists rebuild faster in projects with waiting messages:**
  - Each rebuild read every waiting message in full just to see who wrote it. On the Mac's busiest project that was 4.9 MB, about once a second. It now reads only the author, and keeps the answer until a waiting message changes.
  - Counting each conversation's waiting messages no longer reads the messages themselves.
- When a twin passes on the same projects again, only the ones that changed have their conversation lists read again from disk. Before, every request did that for all 18 projects.
- Settings opens and saves again for admins. 2.368.39 included part of an unreleased setting for the most automation runs at once, without its field. Filling the form stopped there, and saving failed.

## 2.368.41 — 2026-12-12

- Conversation lists read each conversation's agent runs once instead of twice. A conversation can have over a thousand runs, and the second read took about 0.5 s of every 30 s on the Mac.

## 2.368.40 — 2026-12-12

- **The app stays responsive while a worktree is merged and lists are open:**
  - Merging a worktree with a large file copied the file again for every 64 KB read from git. On the Mac that took about 2.6 s of every 30 s, plus a large share of memory cleanup. Each part is now copied once.
  - Each conversation list worked out about 1,400 folders where transcripts could be, and checked every missing one. A list now reuses those folders and checks their parent folders. A folder created since is still noticed by the next list.
  - Each conversation list also rebuilt the same project description up to 21 times. It is now built about twice per list.

## 2.368.39 — 2026-12-12

- Moved the native OpenAI Codex sign-in from Harnesses into Connections. Pi's ChatGPT profiles stay where they were, under Pi, labelled ChatGPT via Pi.

## 2.368.38 — 2026-12-12

- **File sync gets through a large backlog of deletions:**
  - When many worktrees are removed at once, a machine can queue hundreds of thousands of file deletions. On the Mac that was 354,000.
  - Each pass of the transfer loop read every one of those deletions, even while they could not be applied yet, and read the whole queue to find the next retry time.
  - That kept file sync at full load for hours. It never finished catching up, and other requests to it timed out after a minute.
  - Each pass now reads only the deletions it can hand out, and finds the next retry time from an index.

## 2.368.37 — 2026-12-12

- **The app loads much faster over a relay:** the first screen is about 2.3 MB of HTML, CSS and JavaScript and none of it was compressed, so over a slow link it took 25 to 80 seconds. These files are now sent gzipped to browsers that accept it (the index page goes from 371 KB to 74 KB).

## 2.368.36 — 2026-12-12

- **Deleting a profile while its sign-in is still running is a warning, not an error report:** the node refuses that delete on purpose. Delete now shows a warning to cancel the sign-in first, and other refusals (a busy profile, an assignment that still selects it) show their reason the same way. Other delete failures are still reported.

## 2.368.35 — 2026-12-12

- **A copy Safari refuses is no longer reported as an error:** Safari blocks clipboard writes it does not tie to a click or key press, with "The request is not allowed by the user agent…". Copy buttons on messages, relays, teams and automations now shows a warning to select the text and copy it, and copy-on-select stays quiet. Other copy failures are still reported.

## 2.368.34 — 2026-12-12

- **File sync says why it lists a peer's whole index again:** a large listing that restarts leaves a warning with the reason (new index generation, records pruned above our position, shrunk index). No behaviour change.

## 2.368.33 — 2026-12-12

- **A machine that invited one twin and was invited by another now takes its inviter's administrator:** any settled relationship, even one settled as the inviter or revoked, stopped the machine from adopting. The Homeserver kept its own administrator while its twins shared another, so each treated the other's data as a stranger's. Only a live relationship the machine itself accepted counts now.

## 2.368.32

- Give the Codex preview Joint Bob’s supervised shell, project file tools, scoped skills and managed MCP. Check managed tool calls and results with Guardian.
- Finish file-sync listings across a bulk-forget page and keep teams with Bob off in their Inbox folders.

## 2.368.31 — 2026-12-12

- **Workspace cleanup works on machines whose worktrees are on another disk:** releasing a workspace moves its files into a recovery folder, which failed with "cross-device link not permitted" where the worktrees folder is on a different disk than the data folder (the homeserver). The recovery folder now sits next to the worktrees there.

## 2.368.30 — 2026-12-12

- **Retired worktrees are removed even when their files are still listed:** a retirement note now removes its folder on every machine unless a conversation is open in it. Before, a machine whose file list was still catching up kept folders that other machines had already removed.

## 2.368.29 — 2026-12-12

- **No freeze five minutes after an update:** the agent updater runs five minutes after each restart. When it replaced an agent install, it deleted the old one while the app waited: 1.7 seconds on the Mac. The old install is now deleted in the background.
- **Shorter pauses while Claude conversation lists build:** reading Claude's conversation folders checked every entry one at a time while the app waited, about 0.3 seconds for this repository's folders. The folders are now read without those checks.

## 2.368.28 — 2026-12-12

- **Fewer pauses while lists build and worktrees are checked:**
  - Every conversation list, and every worktree the hourly cleanup checks, read all of the project's conversation records again. On the Mac that was about 1.6 million records an hour, and clearing them away paused the app for over a second at a time.
  - A project's records are now read once and shared until one of them changes.
  - The cleanup also reads each project's list of worktree conversations once per run instead of once per worktree. It still reads everything afresh before it releases a workspace.

## 2.368.27 — 2026-12-12

- **Model routing:** GPT-6.3 Astra (released 2026-12-11, same price as 6.2 Astra) is now a later Pi candidate with 6.2 Astra's scores, so the Astra tier stays scored once the app lists it. No first pick or thinking level changed.

## 2.368.26 — 2026-12-12

- **No slow spell every hour from the worktree cleanup:**
  - The cleanup checks every worktree once an hour, and five minutes after each restart. On the Mac that is 826 worktrees, and a run took about 25 minutes with the app near full load.
  - For each worktree it searched all of the project's conversations, not just the worktree's own. It also replaced the project's usage import and pushed the project's lists out of memory, so they were rebuilt afterwards.
  - It now looks only for the worktree's own conversations and leaves the project's lists and usage import alone.
  - A worktree whose conversations or local use are recent is kept straight away, without listing or comparing its files. That was 542 of the 826.

## 2.368.25 — 2026-12-12

- **Bob Auto moves a conversation to the cheapest model that is good enough:** a conversation already running on a stronger model kept it for simple questions, because staying on the current model was ranked ahead of the lowest adequate score. In one day, 13 level-1 Claude turns (status checks, short explanations) ran on Opus although Sonnet or Haiku met the level, and one Pi conversation stayed on GPT-6.2 Astra at four levels where GPT-6.2 Sol met every minimum. The lowest adequate score now decides first; staying on the current model only breaks an exact tie.

## 2.368.24 — 2026-12-12

- **Machines drop worktrees other machines removed:** removing a worktree leaves a small retirement note that tells every other machine to delete its copy. Machines that never opened that worktree skipped downloading these notes, like the rest of an unused worktree, so their copies stayed. The Mac had none of the homeserver's 541 notes and still listed hundreds of finished automation worktrees. The notes now reach every machine, and the leftover copies go at the next cleanup.

## 2.368.23 — 2026-12-12

- **Less load in the minutes after an update:**
  - Kiro, Antigravity and Pi each keep every project's conversations in one shared folder, and each project's list checked every file in it.
  - After a restart about forty projects are listed at once, so the same files were checked dozens of times. On the Mac that reached 1.5 million file checks a minute for about ten minutes after each update.
  - Lists now share what they checked for up to 10 seconds. A transcript reported as changed is always read again.

## 2.368.22 — 2026-12-12

- **Large projects sync their history over a relay again:** a twin allowed 30 seconds for the whole list of a project's conversations. A project with thousands of conversations takes its owner up to 15 seconds to list and then crosses the relay, so it failed with "The operation was aborted due to timeout" on every pass. The list now has two minutes.

## 2.368.21 — 2026-12-12

- File sync now updates pending-transfer counts as files change instead of recounting the entire queue for every status report. This keeps status checks responsive during large syncs.

## 2.368.20 — 2026-12-12

- **Sub-agent usage in conversation lists is read through an index:** each sub-agent run's usage check read every usage row of its project (up to about 4,500). It ran for every sub-agent run each time a list was rebuilt.

- **Finished automation runs no longer leave their worktrees behind:** a run removes its worktree once, when it ends. A restart, an interrupted run or work still active at that moment skipped it, and nothing tried again. One machine had kept 230 such worktrees, which every machine then listed. The worktree sweep, every 30 minutes, now finishes removing them for runs that have ended, on the machine that ran them. Worktrees with live work are still kept, and other machines drop their copies when the removal reaches them.

## 2.368.19 — 2026-12-12

- **Twin transcript checks are cheaper:** when a twin asked which transcripts a shared project has, each transcript took four file checks. It now takes one, plus one per folder. Links leading out of an agent's folder are still refused.

## 2.368.18

- Create Codex’s private home before first launch and keep the shared picker working if Codex cannot start.

## 2.368.17 — 2026-12-11

- **Conversation lists stop re-reading transcripts kept in other folders:**
  - Some conversations' transcripts sit outside the project's own folders: one received from a twin keeps the folder it was written in, and Pi keeps every project's transcripts in one folder.
  - Every rebuild of a list read all of these again, about a thousand in a busy project. On the Mac that was most of 180,000 file checks in 40 seconds.
  - Lists now keep them and read one again only when it is reported changed or first appears. They are also re-read when the project's list is cleared, and after 5 minutes at most.

## 2.368.16 — 2026-12-11

- Conversation lists now reuse Kiro transcript details from the same scan instead of checking each matching file twice.

## 2.368.15 — 2026-12-11

- **Opening a conversation no longer reads every conversation in its project:** to find one conversation's history, Joint Bob read every conversation record in the project. Contigos has 3,600 of them on the Homeserver. That happened on every chat open, every check of a waiting conversation and every recovery after an update. On 2026-12-11 it was the largest single cost on a Homeserver busy 97% of the time, whose slow replies made sync between machines time out. Now it reads only that conversation's rows.

## 2.368.14

- Keep the shared model picker working when Codex is not installed or signed in.

## 2.368.13

- Install and verify Joint Bob’s own OpenAI Codex engine before sign-in. An external executable or path is no longer needed.

## 2.368.12 — 2026-12-11

- **A new conversation summary no longer rebuilds every conversation list:** when the summary shown on a control center card was rewritten, every project's conversation list was rebuilt. The board reads summaries itself, so pages are now just told to refresh.

## 2.368.11 — 2026-12-11

- **Sync between machines no longer times out because the Homeserver is overloaded:** each time a machine sent the Homeserver a person's profile (their pins, recent conversations and preferences), the Homeserver threw away every project's conversation list for every person and rebuilt them all. On 2026-12-11 profiles arrived several times a minute. That meant about 290 rebuilds a minute and a server busy 95% of the time, so other machines' requests timed out whether they came directly or through a relay. Now a profile only refreshes that person's own lists.
- **Twins stay strict about whose events they take:** the 2.368.8 fix for twins that kept separate administrators also let one twin accept events from a third machine's visitor who was signed in on the other twin. Now only the other twin's own administrator's events are accepted.

## 2.368.10 — 2026-12-11

- **Bob's messages no longer rebuild every conversation list:**
  - Each time Bob posted or settled a message, every project's conversation list was rebuilt. On the Mac that happened once or twice a minute, about 40 lists each time. Bob's messages are not part of these lists.
  - Bob's buttons can still change what a list shows (marking a conversation done, a review, auto respond), so pressing one refreshes the lists once.
  - Turning auto respond on, off or stopping it updates its own project's list.

## 2.368.9

- Add a read-only OpenAI Codex preview with node-local ChatGPT sign-in from Settings and native model discovery in the chat and automation pickers. Pi remains unchanged.

## 2.368.8 — 2026-12-11

- **Twins stop refusing each other's sync with "Peer returned 403":**
  - **Bob settings:** each time a machine started, it sent Bob's settings again for every account that had ever used Bob, including accounts that only came from other machines. One example is the administrator of a machine that used to be a twin. The person's other machines refused those as someone else's, so Settings → Cluster showed "Peer returned 403" for them after every update. Now a machine re-sends only its own people's settings.
  - **Twins with different administrators:** a twin that kept its own administrator now accepts the other twin's events for that twin's administrator. Before, it refused them as a visitor's.

## 2.368.7 — 2026-12-11

- **Answers this machine keeps until their data changes are kept again:**
  - 2.368.4 added logging for slow database queries. The way it timed them made the app's cache treat every stored answer from its main database as out of date.
  - From 2.368.4 on, settings, sharing checks and many other reads were worked out again on almost every call. That kept the app busy and made screens such as Settings → Cluster slow to load.
  - Queries are now timed in a way the cache recognizes. A test checks that stored answers survive writes to other tables.
- **Fewer conversation-list rebuilds:**
  - A transcript received from another machine now updates only that conversation. Before, the app reread every transcript folder of the project, up to eleven times a minute on the Mac.
  - A machine that resends project locations no longer rebuilds lists when no location moved.
  - The check for whether team tables exist is remembered once the table is found.

## 2.368.6 — 2026-12-11

- Hourly cleanup now releases verified idle workspace files on this machine without deleting conversations or other machines’ copies. Reopening restores the same workspace.

## 2.368.5 — 2026-12-11

- **A newly ignored file no longer makes other machines re-download a whole file list:**
  - When a file a machine had already shared became ignored (for example after a new ignore rule), the machine signalled its peers that records were missing. Every peer then downloaded that folder's entire file list again and recalculated everything.
  - On 2026-12-11 one such reset meant re-pulling 1.3 million entries from the homeserver, at about 110 a second.
  - Machines now send a small "forget this file" record instead, and each peer removes just that one entry.
  - Machines on older versions keep the old behavior until they update.
  - A change that ignores more than 5,000 files at once still triggers a full re-download.
- **The one-time cleanup from 2.368.4 works in small steps:** it removed the stored differences of a worktree in one go, which held file sync for up to 1.2 s at a time (the new slow-query log showed it). It now works 2,000 rows at a time.

## 2.368.4 — 2026-12-11

- **Downloads waiting for disk space no longer churn every minute:** when the disk is below file sync's floor (1% of the disk), every download waiting for space used to be released, offered, refused and blocked again each minute. On 2026-12-11 that was all 30,600 queued downloads on the Mac, about 60,000 row writes a minute. They now stay as they are until the disk has room, which is checked once a minute.
- **Worktrees only one machine holds no longer count as differences:**
  - A worktree file that differs only because one machine doesn't download that worktree is no longer listed as a difference. It's counted again once both machines hold the worktree.
  - These were most of the Mac's differences: 1.8 of the 2.4 million against Contigos, and 0.99 of the 1.15 million against the homeserver.
  - After this update, the rows stored before go once, one worktree at a time. Settings → File sync then shows only differences in worktrees both machines use.
- **Slow database work shows up in the performance log:** any database statement or file-sync transaction that takes 500 ms or more is now a `slow_operation` line (`nodeDb.query`, `fileSync.query`, `fileSync.transaction`), naming the statement and the function that issued it. On 2026-12-11 a count fixed a month earlier came back when its table grew fourfold, and nothing showed it until the app felt slow.
- **Scale guards for the hot paths:** a new test runs the status refresh and the transfer loop's look at its queue at two table sizes, ten times apart, and fails if the cost grows with the table. The code from before 2.367.40 fails it (264 ms became 2,642 ms; 1.5 s became 26 s), and so does main before this release.

## 2.368.3 — 2026-12-11

- **Handing a project to another machine no longer fails when the project is also shared into a cluster that machine is not in:** the new owner refused it with "Unknown cluster: …". It now keeps the shares into the clusters it belongs to and leaves the others out, as intended.

## 2.368.2 — 2026-12-11

- **Bob's review check no longer gives up on a conversation you stopped:** stopping a turn, or editing a message Bob had queued, made Bob leave the conversation alone for good, so a later turn that stopped half done was never checked or pushed on. On 2026-12-11 "Install Contigos" ended with work left and sat in Needs review. Now Bob judges it again once you write a new message.
- **Each answer says what Bob decided about it:** every verdict Bob reaches (done, go on, needs you) and every time he passes over a turn without judging it is now kept, with the reason and who decided, and shows as a note under the answer it was about. Before, only the newest verdict was kept, and the reason for a skip was lost on restart.

## 2.368.1 — 2026-12-11

- **Logging out no longer fills the screen with "Unauthorized" errors:** background refreshes still in flight at sign-out came back refused and each raised its own red error. Now the sign-in screen is the only message. A wrong password on the sign-in form is still reported.

## 2.368.0 — 2026-12-11

- **A project can be handed to another machine:** in Settings → Clusters, each member's row now has "Make owner of a project" for the projects this machine owns and shares in that cluster. The chosen machine becomes the project's owner and decides who it is shared with. It keeps the clusters it belongs to, and the project's settings now come from it. This machine keeps its copy and gets the project like any other member. The new owner must be online and already have the project. If it cannot be reached or refuses, nothing changes. Machines that are offline learn of the new owner when they reconnect.

## 2.367.40 — 2026-12-11

- **File sync stops re-reading millions of rows to count differences:** each time a shared folder changed, file sync recounted every file that differs from each other machine. For worktrees that's 0.5–2.4 million files per machine (most are worktree files this Mac hasn't downloaded). On 2026-12-11 this kept the Mac reading 130–160 MB/s from disk and slowed everything else. Counts now come from a dedicated index and stop at 10,000. Settings then says "More than 10,000", and the differences list still shows the exact number. On the real database, a count took 17 s from disk; it now takes 0.14 s. The first start after this update builds the index once, which pauses file sync for about two minutes.

## 2.367.39 — 2026-12-11

- **One restart for a run of releases:** each automatic update restarts the app, reloads open windows and starts a catch-up. When several releases came out close together, a machine installed them one by one, because each restart checked again two minutes later and found the next release. On 2026-12-11 the Mac restarted six times between 15:37 and 16:02. Now an automatic update waits until the newest release has been out 15 minutes, then installs it, so a run of releases ends in one restart. "Update all nodes" and installing an update from Settings are not delayed.

## 2.367.38 — 2026-12-11

- **A machine's new address reaches every cluster, even when one is off:** saving a machine's name or Discoverable URL sends it to each cluster's manager in turn, and the first manager that didn't answer stopped the rest. On 2026-12-11 ai-kms-test had been off since the day before, so this Mac's address could never reach the Home or Contigos clusters after it, and Settings showed "Cluster peer is unavailable". Now an unreachable manager is skipped, the save succeeds, and Settings names the clusters not reached yet. Those clusters get the address the next time the machine starts or a relay reconnects.

## 2.367.37 — 2026-12-11

- **A setting changed while the conversation reconnects is a hint, not an error report:** changing the model, thinking level or automatic replies while the page was briefly disconnected, for example right after a Mac wakes, showed "Not connected" as an error and sent an error report. It now shows the same short warning as other actions in that moment, "Conversation is not connected yet. Try again in a moment.", and nothing is reported.

## 2.367.36 — 2026-12-11

- **Machines talk to each other directly when they can:** another machine was reached through the relay whenever the relay saw it online, even when its own address worked. On 2026-12-10 the homeserver, the home Mac and Contigos answered directly over Tailscale in 0.06–0.65 s, while hundreds of requests relayed to them timed out. Contigos team screens and file sync went over that relay. Now a machine's own address is used once a quick check shows it answers, and the relay carries a request until then. If the address stops answering, for example when a VPN blocks Tailscale, requests go back to the relay for a while. Machines that can only be reached through the relay are unchanged.

## 2.367.35 — 2026-12-11

- **Deleting a Kiro profile on Node 22 no longer fails while Kiro finishes signing out:** the 2.367.32 retry only repeated the last step of the folder removal, so a file Kiro wrote after the removal listed the folder still failed the delete with "ENOTEMPTY: directory not empty". The whole removal now starts over, on every Node version.

## 2.367.34 — 2026-12-11

- **Conversations no longer vanish from a project's list:** since 2.367.28 a project that held one Google Antigravity conversation with nothing in it yet could list only its Antigravity conversations and unstarted ones. Every Claude, Pi and Kiro conversation was still on disk but missing from the list, including one just started. They are listed again.
- **The hourly clean-up no longer deletes a conversation that has messages as "empty":** with the list broken as above, a conversation that began on one agent and continued on another looked empty, and the clean-up deleted it an hour later, messages included. The clean-up now checks every part of a conversation on record before it treats it as empty or as too old, whatever the list shows.

## 2.367.32 — 2026-12-11

- **Deleting a Kiro profile no longer fails while Kiro finishes signing out:** Kiro's logout can still be writing into the profile's sign-in folder when the folder is removed, which made the delete show "ENOTEMPTY: directory not empty" even though the profile was already gone. The removal now retries briefly.

## 2.367.31 — 2026-12-11

- **An empty profile name is a hint, not an error report:** choosing Add profile in Settings › Connections without a name showed "Enter a profile name first." as an error and sent an error report. It is now a short warning next to the focused name field, and nothing is reported.

## 2.367.30 — 2026-12-11

- **Secrets created from a conversation menu are attached immediately:** saving a new secret there no longer requires a second Save accounts click before the agent can use it. Existing selections in the picker stay untouched.

## 2.367.29 — 2026-12-11

- **A sign-in request from an older conversation is announced, not reported as an error:** when a browser in another conversation waits for sign-in, the page names that conversation in a notice. It looked the name up in the project's list, which holds only the newest conversations, so a sign-in from an older one showed "Could not check for browser sign-in requests" and filed an error report. The page now looks up that one conversation, and a conversation that was deleted or is not visible to you is skipped quietly.

## 2.367.28 — 2026-12-11

- **Synced conversations in old project folders show their real titles:** the projects and Inbox now find transcripts through the sync receipts, even if the files arrived under folders the receiving Mac no longer lists for that project. They no longer show up as new drafts.
- **Twin Inbox keeps team conversations in their own sections:** a twin reads team labels for shared projects from the account’s home machine, without taking over team access or controls.

## 2.367.27 — 2026-12-11

- **A sign-in card that loses the browser to another window no longer files an error report:** the same person can have the sign-in card open in two places at once, for example on two machines, or in a Joint Bob page opened inside the very browser that is waiting for sign-in. Each card takes control of the browser before reading the sign-in step, so one can take it away just before the other reads. The losing card already says "Could not read sign-in. Refresh the step or open the browser", but it also showed an error and sent an error report for "Only the controlling human can use the sign-in card". It now only shows its own message.

## 2.367.26 — 2026-12-10

- **File sync no longer works out everything again after each restart:** on every start, file sync decided from scratch what each folder needs from every other machine, path by path. On the Mac that was 2.7 million paths against four machines, and it kept a core busy for about six minutes after every update. The answer was already stored, and it is kept up to date as files and other machines' lists change. Now a start reuses it when a full working-out had finished and nothing has invalidated it since. It is worked out again when the shared machines change, when the folder's rules change, when the decision code changes in an update, or when the previous working-out never finished.

## 2.367.25 — 2026-12-10

- **A Claude conversation copied from another machine is listed even before that machine's folders are known here:** a Claude transcript was listed only when its working folder was one this machine knows for the project. A worktree conversation copied from another machine names that machine's worktree folder. Until the worktree's own files reached this machine, the listing dropped the transcript. Because the file was on disk, it did not show the conversation as a draft either, so moving the conversation here was refused with "Conversation was not found on the destination node". A conversation the project has a record of is now listed wherever it ran, as Pi conversations already were.
- **A worktree conversation moves only once its worktree has arrived:** a conversation opened on a machine without its worktree ran in the project's own folder. Taking ownership of one now waits, saying which worktree is still synchronizing.

## 2.367.24 — 2026-12-10

- **File sync can profile itself:** after a restart the file-sync worker kept a core busy for about six minutes, and nothing could say what it was doing. The server's own profile covers only its main thread. A file named `file-sync-cpu-profile.request` placed beside the log now makes the worker write `file-sync-cpu-profile.cpuprofile`. The file may hold the number of seconds to profile, at most 120. If the file is there before a restart, the profile covers the worker's start.

## 2.367.23 — 2026-12-10

- **Older conversations can move to another machine again:** machines offered each other only the 50 most recent conversations of each project, the number a history list shows. A conversation that dropped out of those before it was copied could never reach another machine, so moving it there was refused with "Wait for the conversation transcript to synchronize". The same limit hid older conversations from the checks a move and a file link make. Every conversation is offered and found now. The first time a machine runs this release, its peers copy the older conversations they were missing.

## 2.367.22 — 2026-12-10

- **Conversation lists cost less to rebuild, so machines in a busy project stay responsive:** a project's conversation records can name transcripts that were written on another machine, outside every folder the project lists. Every rebuild of the project's list handed all of them to the kept list again, though they could never join it, and re-read each one. In the Contigos project that was about 1,000 transcripts per rebuild, and the rebuilds took a tenth of the Mac's CPU. Each such transcript is now handed over once, and again only after it changes. A Pi transcript nothing has changed since it was last read is no longer reopened. In a test with 1,000 such transcripts a rebuild went from 110–200 ms to 38–49 ms.

## 2.367.21 — 2026-12-10

- **Only a caller's own cancellation of a conversation transfer is treated as quiet:** 2.367.16 stopped reporting an error when the page closed during a transfer, but it also silenced any other failure that happened after that moment. Now only the cancellation the caller caused is logged as a warning; every other failure of the transfer is still reported.

## 2.367.20 — 2026-12-10

- **An away machine no longer raises an error report when the automation editor opens:** opening an automation whose machine did not answer showed "Could not load automation settings" with a Retry button, as intended, but also an error toast and an error report ("Could not complete GET /api/automations/options: The machine that owns it did not respond"). The editor's own message and Retry now cover it.

## 2.367.19 — 2026-12-10

- **The Inbox checks every part of a conversation before offering Fork or Move or copy:** 2.367.17 looked only at a conversation's first and current agent, so one that had passed through Antigravity in the middle still showed both entries in the Inbox and failed when chosen. Inbox rows now carry the agent of every part, as the conversation's own menu does.

## 2.367.18 — 2026-12-10

- **New worktrees are ready in about a quarter of the time:** a new worktree also gets a copy of the project's small git-ignored folders, meant for local settings. Folders of build or test output that stayed under 8 MiB were copied too: in Joint Bob's own project they were 6,600 of a new worktree's 9,590 files, and all of it was copied a second time as the worktree's starting snapshot. Ignored folders with more than 200 files are now left out like the large ones. The snapshot also copies several files at a time. Creating a Joint Bob worktree went from 8.3–9.2 seconds to 1.8–2.2 seconds, and from 20,574 files to 5,440.

## 2.367.17 — 2026-12-10

- **The Inbox no longer offers Fork or Move or copy for Antigravity conversations:** 2.367.14 removed these entries from a conversation's own menu, but an Inbox row's menu still listed them, and choosing one failed with "That action is not available for this conversation". The Inbox now uses the same check: both entries appear only when the conversation's agents can copy its history.

## 2.367.16 — 2026-12-10

- **Leaving during a conversation transfer no longer raises an error report:** closing the page or the request while a conversation was moving to this machine cancelled the transfer, as intended, but the cancellation was then reported as an unexpected server error ("Transfer cancelled by the caller"). Nobody is waiting for that answer, so it is now only noted in the log.

## 2.367.15 — 2026-12-10

- **A refused ownership move no longer raises an error report:** forcing ownership, taking ownership, or moving a conversation to another machine while that machine could not accept it yet (for example, its copy of the conversation had not finished synchronizing, or a turn was still running) showed an error toast and sent an error report. The machine's answer, such as "Wait for the conversation transcript to synchronize before forcing ownership", now shows as a warning, since it tells you what to wait for.

## 2.367.14 — 2026-12-10

- **Fork and Move or copy are no longer offered for Antigravity conversations:** a conversation's menu offered Fork conversation and Move or copy to project for every agent, but Antigravity conversations cannot be copied yet, so choosing either failed with "This provider does not support conversation forks" and sent an error report. The menu now shows these entries only when every agent in the conversation can copy its history.

## 2.367.13 — 2026-12-10

- **Mobile Inbox keeps automations and teams separate:** the automation status sections start collapsed, keep their counts visible, and stay labeled as you scroll. Each project's conversation list also separates automation runs that need attention, are running, or are ready for review from older runs.

## 2.367.12 — 2026-12-10

- **Connections over a VPN survive a dropped request:** where a VPN blocks WebSockets, a machine reaches the relay by sending ordinary web requests (long-polling). When one of those requests failed, even with a brief error from the proxy in front of the relay, the machine dropped the whole connection, and every open conversation and request to that machine failed at the same moment. On 2026-12-10 this happened every few minutes with the Contigos relay, and moving a conversation to Contigos failed after 93 seconds. The machine now retries a failed request for up to 30 seconds while the connection stays open. Both sides confirm what they received, so a retry never loses or repeats data. A relay that hasn't been updated works as before.

## 2.367.11 — 2026-12-10

- **Moving a conversation to a machine that is away no longer raises an error report:** choosing another machine for a conversation, or taking ownership there, while that machine was briefly unreachable failed with "fetch failed" and sent an error report. It now shows a warning that names the machine and asks you to reopen the conversation to check which machine owns it, since a move that timed out may still have gone through.

## 2.367.10 — 2026-12-10

- **File links answer within seconds:** clicking a file named in a conversation could wait 30 seconds and then say "The machine holding this file did not answer", even though the machine was up. When the link's path didn't match a file exactly, the machine listed every folder of the project to find it by name, including git's own store and installed dependencies, one folder at a time. On a large project that took longer than the 30 seconds the asking machine waits. The search now skips git's store and installed dependencies unless the link names them, and searches build and scratch folders only when nothing else matched. It reads several folders at once and gives up after 10 seconds with "File not found" rather than leaving the link waiting.

## 2.367.9 — 2026-12-10

- **A file link whose machine is away no longer raises an error report:** opening a file link from a conversation while the machine holding the file was briefly unreachable showed a toast and sent an error report, although the file dialog already said the machine did not answer. That answer now shows only in the dialog, like a missing file.

## 2.367.8 — 2026-12-10

- **Settings opens at once:** Settings said "Loading settings…" for 4 to 6 seconds every time it opened. It waited for each agent (Claude, Pi, Kiro, Antigravity) to confirm it was installed and signed in, and the Pi check alone took 4 seconds. Settings now opens without waiting. The Antigravity sign-in line says it is checking, then shows the answer when it comes.
- **Teams no longer ask every machine every 12 seconds:** each open window refreshed the team list by asking every machine in every cluster, and waited for the slowest (2.7 seconds a time, five times a minute on the Mac). It now gets the list the machine saw in the last 15 seconds, at once, and the machine looks again in the background.

## 2.367.7 — 2026-12-10

- **Less work for every open window:** when a conversation changed anywhere (an agent writing on another machine, a run starting or ending), every open window reloaded the conversation list of the project it was showing, whichever project had changed. On the Mac that came about 40 times a minute. Now a window reloads its list only when its own project changed; the running list and the Inbox still follow every change.

## 2.367.6 — 2026-12-10

- **Conversations on other machines open on a VPN:** a VPN such as Citrix blocks Tailscale, so every other machine is reached through a relay. The VPN lets a relay connection open, then stops delivering anything on it. Joint Bob noticed only after 90 to 120 seconds, and every open and every retry waited on the dead connection meanwhile. A conversation took 66 seconds to open, and others stopped at "Execution node connection timed out". Now a request that waits on a relay asks it for an answer, and a relay that stays silent for 8 seconds is replaced at once.
- **An update no longer breaks the relays again on such a network:** each restart had forgotten that WebSockets go silent there, and lost about four minutes to silent connections before switching to the slower but working method. A machine now starts on the working method for half a day after that happened. When the network changes, or a WebSocket stays up again, it goes back to WebSockets.

## 2.367.5 — 2026-12-10

- **A message Bob Auto moves to an agent without a pool no longer fails with "Selected subscription pool requires pool-aware execution":** a message queued on an agent whose subscription choice is a pool, such as Claude or Pi, can be routed by Bob Auto to an agent that has no pool, such as Kiro. Joint Bob then named the sign-in under the message from the agent it was queued on, which looked up that agent's pool outside a pool attempt. The message failed with that error, stayed queued and sent an error report. The sign-in shown is now the one of the agent and model the turn starts on.

## 2.367.4 — 2026-12-10

- **Automations have their own Needs you, Running and To review:** runs that schedules, webhooks and assistant teams start were mixed into your own groups, so on the phone the morning and evening team runs filled the Inbox. They are now listed apart, under Automations need you, Automations running and Automations to review, after your own groups; each is shown only while it has something in it. The greeting and the Inbox badge still count everything that waits for you. By project, a project's "Automations & teams" line shows its own need-you, running and to-review counts.
- **Hide automations also hides assistant teams' conversations and webhook runs:** it hid only the runs of schedules. A team's alert (a proposal or an access request) stays, since it waits for you, and the phone's note still counts what the filter hides.

## 2.367.3 — 2026-12-10

- **A Claude message no longer fails with "Unexpected end of JSON input" when its machine is busy:** before a queued Claude message starts, Joint Bob asks Claude whether that machine is signed in. When the machine froze for longer than that check's 10 seconds, the check's answer could be lost even though Claude had already answered that it was signed in. The message then failed with "SyntaxError: Unexpected end of JSON input" and sent an error report. An answer that says signed in now counts even when its details were lost, and the message starts.

## 2.367.2 — 2026-12-10

- **A machine's late running-state update is no longer reported as an error:** machines tell each other every two seconds which conversations they are running. When one of those updates arrived more than a minute after it was put together, for example from a machine that paused or went to sleep in between, the receiving machine refused it, as it should, but answered with a server error and sent an error report. It now refuses it as a bad request and logs a warning. The sender's next update, two seconds later, is applied as before.

## 2.367.1 — 2026-12-10

- **Start now on a queued message no longer fails while an interrupted turn resumes:** after an update or restart, Joint Bob resumes the turn it interrupted. Pressing Start now on a queued message during that resumed turn stopped it as asked, but then showed "Stopped to run the queued prompt you started now" as an error, sent an error report, and paused the queue, so the message did not start until Start now was pressed again. Stopping the resumed turn this way is now treated like stopping any other turn for a queued message: no error is shown and the message starts as soon as the turn has stopped. A resumed turn that fails on its own still shows the error and pauses the queue.

## 2.367.0 — 2026-12-10

- **Closing the browser's microphone prompt is no longer reported as an error:** tapping the microphone in a conversation or a team chat and then closing or refusing the browser's request to use the microphone showed an error and sent an error report. Refusing or closing that request, or a device with no microphone, now shows a warning that the microphone could not be used. Other microphone failures are still reported.
- **Auto reply nudges an agent that stops after announcing its next step:** some agents end a turn with "Now let me inspect the code." without doing it, and auto reply then waited for its responder, about 20 minutes a step. Before the responder runs, the decision model set up in System AI is asked whether the agent stopped mid-work on a step it can do itself. When it is sure, a short "go on" is sent at once. With no decision model, or no answer from it, the responder's own agent asks its smallest model the same question, with a 30-second limit. An unsure answer, or a stop right after a nudge, still goes to the responder, and nudges count toward the run's response limit. The Auto badge names the judge that decided.
- **A turn that an update or restart interrupted mid-work resumes by itself:** recovery used to stop such a turn with "Check what finished before continuing." and hold the conversation's queue until someone stepped in. It now continues, first checking what already finished (the transcript, the working tree, and any processes, pushes, deploys or messages it started) and not repeating anything whose outcome is uncertain. A turn whose earlier agent process is still running, or whose original message cannot be confirmed, still stops as before.

## 2.366.55 — 2026-12-10

- **The lists right after an update come back sooner:** a restarted machine has no lists kept, so the running list, the review inbox and the board asked for every project's list at once. On the Mac that meant 44 projects at once, each waiting on all the others for about 14 seconds, and the project you had open waited behind them. They are now built a few at a time, and the project you are looking at goes first. In a test with 20 projects, the first lists after a restart came in 4 to 5 seconds instead of 13, and the open project's own list in about a tenth of a second instead of half a second.

## 2.366.54 — 2026-12-10

- **Opening a conversation no longer lists its whole project first:** Bob's messages, waits, auto reply and pages reconnecting after an update open a conversation by its id. Each of those opens used to list every conversation in the project first. On the homeserver that was about 55 opens a minute, up to 3 seconds each and an eighth of its processor. On the Mac, the conversations reopening after an update waited 16 to 33 seconds. Now the conversation is looked up directly, about twice as fast in a project of 1,500 conversations, and the project's list no longer has to be rebuilt for it.
- **Conversation lists order their rows in one pass:** ordering a project's conversations compared every row with every other row, on every list and open.

## 2.366.53 — 2026-12-09

- **A conversation opens on its newest messages:** opening a conversation waited for up to 500 of its messages before anything was drawn; for one on another machine that was 8 to 38 seconds today. It now opens on its latest turns (at most 120 messages), drawn as soon as they arrive. "Show earlier messages" at the top brings the rest and keeps you on the message you were reading. The conversation's total time still counts every turn.
- **Every action shows at once that it was taken, on every screen:** each screen saved its own way (send the change, often read its whole list again, then draw), and on a busy machine nothing on screen moved for seconds, so a click looked lost. Now any change that has not been answered within a tenth of a second runs a thin bar along the top of the page, over open dialogs too, and the button that started it is marked busy and takes no second click, until the change and the list it reads again have answered.
- **A confirmed Delete or Remove takes its row away at once, everywhere:** the row or card the delete was asked from leaves the moment it is confirmed, instead of when the screen has read everything again. It comes back, and the reason is shown, if the machine refuses. Secret accounts also take the list from the delete's own answer instead of reading it again.
- **Home, the Inbox and the waiting badge no longer wait for other machines:** every read of the board asked each assistant team's host machine for its teams and their alerts (up to 8 seconds) and each other machine of yours for what its conversations are doing (up to 1.5 seconds), about twenty times a minute. On the Mac the board took 2.2 seconds on average, the badge's count up to 5 seconds when a host was slow, and the team list 5.3 seconds. They now answer with what those machines said last, ask them again behind the answer, and tell the page when a team's alerts changed. A machine never heard from is waited for once, for a second at most.
- **A machine with auto reply on stops opening the same conversations over and over:** each conversation with auto reply on (a scheduled run, one Bob drives, any after a restart) is watched through a connection the machine opens to itself. That connection let go as soon as it opened, because the machine's answer left out that auto reply was on, and it came back five seconds later, opening the whole conversation again and listing the project's conversations to find it (about 0.85 seconds). On the homeserver six such conversations made about 50 of these openings a minute, which slowed every conversation opened there. The watch now stays attached while auto reply is on.
- **Home and the Inbox open on what you saw last:** opening the app, or the reload after an update, showed "Loading…" on Home and in the Inbox until the machine had built the board, 15 seconds on a machine that had just restarted. This browser now keeps the last board it read for your account and draws it at once; the machine's answer replaces it when it comes. It is not used after a day, and signing out removes it.
- **The app loads once after an update, not twice:** when a new version took over, the page reloaded itself and the app's offline worker reloaded it again a moment later, so the first screen after an update paid for two loads on a machine that had just restarted. The page now leaves the reload to the worker and reloads itself only if the worker's has not come within a second and a half.
- **The Inbox's system line answers in a moment:** it built the whole board again, waiting for other machines, just to count the conversations of a machine that is away, and every minute it waited for Claude's `auth status` to start. On the Mac it took 2 seconds on average and up to 28. The board is now built only when a machine is away, and Claude's sign-in is checked again behind the last answer.
- **No more five-second freezes when an agent starts:** each turn of each conversation wrote a new 30-day task token into the supervisor's database on the main thread, waiting up to five seconds for its lock. The Mac had 93,000 of them, mostly for the same few conversations, and froze for 5.5 seconds there once today. A conversation now keeps its token for a day.
- **Sharing a profile for automation is instant:** the Connections page read everything again after the change (every project, cluster and rule, about six seconds on a busy machine) and set every profile back to "Checking…". It now draws the changed profile from the machine's answer, and statuses already known stay on screen while they are checked again.
- **Background tasks and browsers of another machine show up sooner:** a conversation's lists of these waited up to a second for every other machine, even one that had answered moments ago. With an answer from the last 30 seconds the wait is now a quarter second: a machine on the same network is still shown live, and one behind the relay shows the answer it gave moments ago.

## 2.366.52 — 2026-12-09

- **Pools can be marked for automations, and an automation's marked pool replaces its cluster's mandatory pool:** a cluster's mandatory pool also decided for automations, so an automation that should run on separate accounts (for example Kiro and leftover Claude credits) in a project whose cluster mandates a personal pool was refused with "This project requires its cluster subscription pool; the automation selected a different pool", or moved to the cluster pool's personal accounts. A pool card in Settings → Connections → Pools now has **Use for automations**. Marking a pool makes every profile in it count as shared for automation. An automation's **Run with pool** offers only marked pools and pools holding a profile shared for automation, and saving or running with another pool is refused with "Pool … is not available for automations". An automation on such a pool runs on it even where the cluster mandates another pool; conversations, automations without a pool and standalone profiles still follow the cluster pool. On update, the pools that automations and their automatic replies already use are marked, and twins receive the mark, so existing automations keep running. This replaces 2.366.51 for automations on such a pool; any other pool is still refused where the cluster mandates one.

## 2.366.51 — 2026-12-09

- **A required cluster pool again overrides an automation's own pool for every agent:** 2.366.50 let an automation run on the pool it selected when its project's required cluster pool has no member for the automation's agent. That bypassed the requirement, which overrides pinned automation choices and stops agents the pool cannot run. This release restores the earlier behaviour: an automation that selects a different pool in such a project stops with "This project requires its cluster subscription pool; the automation selected a different pool", whichever agent it uses, and its auto-responder stops the same way. To run it, choose an agent the required pool has a member for and clear the automation's own pool.

## 2.366.50 — 2026-12-09

- **An automation's own pool runs agents its project's cluster pool cannot:** since 2.366.41, an automation with a selected subscription pool failed every run with "This project requires its cluster subscription pool; the automation selected a different pool" whenever its project's cluster has a required pool, even when that cluster pool has no member for the automation's agent. On the Contigos node a Kiro webhook on its own pool stopped this way, because the cluster pool holds only Pi, Claude and Codex subscriptions. The cluster pool now decides only for agents it can run, the same rule a pinned profile already follows: the Kiro run uses the automation's pool again, and an automation whose agent the cluster pool serves is still refused if it selects another pool.

## 2.366.49 — 2026-12-09

- **A queued message that changed before you acted on it is a warning, not an error report:** Delete, Edit or Force start on a queued message whose status the page showed out of date (for example a second tap on Delete after the first one already removed it) is refused with "Queued message changed. Its status has been updated; try again if it is still queued." and the page gets the current queue. That refusal was also sent as a server error report, from a Mac running 2.366.47. It now shows as a warning and nothing is reported.

## 2.366.48 — 2026-12-09

- **A message that failed to start can be started again:** before a message is handed to its agent, Joint Bob records the turn so a restart can resume it. That record took the queued message's id, and it stayed behind when the start failed or when a restart cut the start off and the turn was resumed. Starting the same message again (Force start, or the queue's next try) then failed with "UNIQUE constraint failed: update_recoveries.id", every time, on a Mac running 2.366.47, and the message stayed stuck at the front of its queue. A new start now replaces the finished record of the earlier attempt; a record that is still running or waiting to be resumed is never replaced.

## 2.366.47 — 2026-12-09

- **Only a real Kiro sign-out is shown as a sign-in warning:** 2.366.46 treated every `kiro-cli whoami` failure with exit code 1 as "Kiro is not signed in on this node". Kiro settings errors exit with 1 too, for example `error: Not a directory (os error 20)` when Kiro's settings folder points under a file, and they were hidden behind the sign-in warning and never reported. The warning now appears only when `whoami` prints "Not logged in"; every other failure shows the real error and is reported.

## 2.366.46 — 2026-12-09

- **A signed-out Kiro is a warning, not an error:** before each Kiro turn that uses the machine's own Kiro sign-in, Joint Bob runs `kiro-cli whoami`. On a Mac where Kiro was signed out, that check failed with a bare "Command failed: …/kiro-cli whoami", so the page showed a red error and sent it as an error report. A signed-out Kiro now says "Kiro is not signed in on this node" with how to fix it (run `kiro-cli login` on that machine, or choose a signed-in Kiro profile for the project in Settings → Profiles, then press Force start); the page shows it as a warning, the message stays queued and nothing is reported. Any other way the check fails is still reported.

## 2.366.45 — 2026-12-09

- **A team member's conversation no longer gets stuck behind a wait result:** on the Contigos node the release manager armed a conversation wait (`joint-bob-task wait`) for a regression run and ended its turn. When the run finished, the wait result was queued in its team conversation, but only team work runs there, so the queue refused it, kept it at the front and sent the refusal to everything waiting in the conversation. Every later request to the release manager on that subject then stopped with "Team conversation requires a live assignment" and was sent as an error report. A prompt that no team work issued (a wait result, a sign-in continuation, a person's own message) is now taken out of the queue without being run, only its own sender hears why, and the next team request runs. Team members can no longer arm a wait: the command tells them to wait within the turn or report what is still pending, because their answer goes back when the turn ends.

## 2.366.44 — 2026-12-09

- **A Claude turn stopped for an update is a warning, not an error:** when a node prepares to install an update, it stops the Claude turns that are running so they can resume after the restart. The stopped turn failed with a plain "Joint Bob stopped Claude to install an update" error, so the open page showed a red error and sent it as an error report, on a Mac running 2.366.40. That stop is now an expected outcome: the page shows it as a warning and nothing is reported. Any other way a Claude turn fails is still reported.

## 2.366.43 — 2026-12-09

- Interrupted conversations and automations recovered in their original threads and run histories when safe; uncertain operations were held for review instead of repeated.
- Team assignments and Telegram replies resumed after a restart without duplicating known or uncertain sends.
- The mobile menu included Bob.

## 2.366.42 — 2026-12-09

- **Deleting a secret account that is already gone is no longer a server error:** on the Contigos node, deleting an account from Settings → Secrets failed with "Secret account not found" as a 500 and was sent as an error report, because the account had already been removed (for example in another window) while the list still showed it. A missing account now answers 404, like one the person may not see, and the Secrets page treats that as done: it refreshes the list and says the account was already deleted instead of showing an error.

## 2.366.41 — 2026-12-09

- **A Claude turn keeps going when its token is revoked while it waits:** a turn that waits on a background task keeps the access token it started with. On the Contigos node Anthropic revoked that token during a 20-minute wait, so the turn stopped with "OAuth token revoked. Please log in again" and was sent as an error report, although the next message, 12 seconds later, ran normally on the same subscription profile's current token. Like a relay token lost in a restart, a revoked token now gets one more try on the same profile, which reads its current token and continues the turn. A token that is still refused then fails the turn as before.

## 2.366.40 — 2026-12-09

- **Antigravity models load when you sign in through a profile:** the model list asked only the machine's own Antigravity sign-in, so a node that signs in through profiles (Settings → Providers) showed only "Antigravity default". When the machine has no sign-in, the lookup now asks the signed-in Antigravity profiles of the account, and a failed lookup is no longer remembered for the whole cache period, so it is retried on the next request instead of pinning the default. The journal line now says why a lookup failed.

## 2.366.39 — 2026-12-09

- **A stopped team request no longer stops the next one in the same conversation:** when a team member's work stopped while its prompt still waited in the member's conversation (a restart left its outcome unknown and the group was told to `/retry`, or a person cancelled it), that prompt stayed queued. Every time the conversation started work again, it refused the prompt and sent that refusal to everything waiting in the conversation. So the `/retry`, or the Chief's next turn on the same subject, stopped too with "Team assignment stopped without a result" and was sent as an error report. The stopped prompt is now taken out of the queue without being run, only the request it belonged to hears why, and the next one runs.

## 2.366.38 — 2026-12-09

- **Kiro models load on a slower node:** the model lookup gave the Kiro service 5 seconds, so on a node where the real catalogue call takes longer (the Contigos node) the picker fell back to "Kiro default" and the log only said `code: null`. It now waits up to 30 seconds, several pickers opening at once share one lookup, and a failed lookup logs whether it timed out and what Kiro said.

## 2.366.37 — 2026-12-09

- **A busy machine no longer works out who may see what again after every unrelated write:** answers that are read far more often than they change (whether a peer may receive a project, who may see a project, a project's row, settings and names) were kept only until the next write to the database, whatever that write changed. A busy machine writes several times a second to tables none of these answers read (signed-request nonces, runtime leases, peer activity), so on the homeserver they were worked out again all the time, about a tenth of its time. Each answer is now kept until a table it was actually read from changes. Joint Bob learns which tables an answer reads from SQLite's own plan of its queries, and gives those tables small triggers that count their writes in a `write_generations` table, so no list of tables has to be kept up to date by hand. An answer whose reads cannot all be traced this way (another database file, a virtual table, a lookup that finishes later) is kept until any write, as before.

## 2.366.36 — 2026-12-09

- **Kiro profiles can be shared for automation:** a Kiro profile now has **Share for automation** like the Claude and ChatGPT ones, so schedules, webhooks and automatic replies can run on it. A node whose conversations run in separate operating-system accounts still runs a Kiro profile only in its owner's account, and Kiro sign-ins never leave the node.

## 2.366.35 — 2026-12-09

- Tests only: a schedule saved without a harness now fails with "Harness ID is invalid" (command schedules have none), and the startup repair test expects that message, which unblocks the release checks.

## 2.366.34 — 2026-12-09

- **A message sent just as Joint Bob starts restarting for an update is a warning, not an error report:** while a machine prepares an update it stops accepting new messages, and open pages are told it is restarting half a second later. A message sent in that moment was refused with "An update is being prepared", shown as an error and sent as an automatic error report. It is now a warning that says Joint Bob is restarting for an update and to send the message again once it reconnects, and no report is sent.

## 2.366.33 — 2026-12-09

- **Finished background tasks no longer pile up on disk:** every shell command an agent runs is kept as a background task with a log file and a row in supervisor.db. Nothing removed them while their conversation was still kept, so one machine collected 105,000 log files (1.3 GB) and a 224 MB supervisor.db, and its disk slowed the whole app. An hourly sweep now removes tasks that finished more than three days ago, up to 10,000 a pass. Running tasks and recently finished ones stay, and the conversation's transcript still holds what the agent read from each task.
- **Fewer freezes on a busy disk:** recording an error report's repeat count, and recording that a peer missed a delivery, no longer wait for the disk to confirm the write. Losing one of these to a power cut costs only a repeat or a retry, but waiting for the disk froze the server for as long as the disk took. The two-second cluster timer also no longer starts a transcript pull while one is still waiting on a slow peer.

## 2.366.32 — 2026-12-09

- **Kiro models load when Kiro is signed in only through a profile, and a Kiro model without the requested effort level still runs:** the model picker and automatic routing asked only the machine's own `kiro-cli` sign-in, so an API-key or IAM Identity Center profile left just "Kiro default". They now fall back to your signed-in Kiro profiles. A turn whose effort level (for example medium) the account does not offer for that model now uses the nearest level it does offer, instead of stopping with "Kiro V3 does not advertise effortLevel=medium for this account".

## 2.366.31 — 2026-12-09

- **A joined cluster no longer offers to remove a pool it does not manage:** in Settings → Connections → Assignments, a cluster's pool row showed **Remove** on a machine that hosts the pool but only joined the cluster. Removing it was refused with "Only the cluster manager assigns its mandatory pool". The row now says "Managed by the cluster" there, and only the cluster's manager can remove it.

## 2.366.30 — 2026-12-09

- **A background result or a Force start that meets a signed-out agent shows a warning too:** since 2.366.27 a queued message that cannot start because Claude is signed out is a warning with no error report. Two paths still showed it as an error and sent the report: a background result (for example a finished wait) that could not start its turn, and a Force start whose stopped turn had failed this way. Both now show the same warning, as they do for the other expected stops such as a used-up usage limit.

## 2.366.29 — 2026-12-09

- **Only the cluster's manager is offered its pool assignment:** in Settings → Connections, adding a pool assignment for a cluster listed every cluster this machine belongs to. On a member machine, choosing one failed with "Only the cluster manager assigns its mandatory pool" and sent an automatic error report. The pool assignment form now lists only the clusters this machine manages, and choosing a pool for a cluster in a provider exception explains that the cluster's manager assigns it, without sending the request.

## 2.366.28 — 2026-12-09

- **A team member whose harness is signed out no longer sends an error report:** when a team member's turn could not run because its harness, for example Google Antigravity, was not signed in on the host machine, the team already told its group that the member stopped and why. The app also sent an automatic error report, as if it were a fault. Signing in is the person's step, so this is now logged as a warning and no report is sent.

## 2.366.27 — 2026-12-09

- **A signed-out Claude no longer files an error report:** when a queued message cannot start because Claude is signed out on the machine running the conversation, the page still shows what to do (sign in there or choose a signed-in subscription profile, then press Force start), now as a warning. It is no longer sent as an automatic error report.

## 2.366.26 — 2026-12-09

- **Kiro profiles can join connection pools:** Kiro profiles (API key or AWS IAM Identity Center) now appear in the pool member picker and can be assigned through pools on the node that holds their sign-in. Credentials remain private and node-local and are never shared over the relay.

## 2.366.25 — 2026-12-09

- **Opening the model picker in a project that uses a cluster's subscription pool no longer fails:** when the pool had no account for a provider, for example a Claude-only pool and Pi's Claude or Z.ai models, listing the models looked for a personal sign-in for that provider. Because the cluster's pool replaces personal sign-ins, this failed with "Selected cluster subscription pool requires pool-aware execution" and sent an error report. The picker now leaves out the models that pool cannot run.
- **Deleting a subscription pool clears its assignments:** personal and cluster assignments of a deleted pool are removed, also on twins. Its profiles are kept, and automations pinned to it move to another compatible pool of the same account or pause.
- **Automations can choose No pool with a standalone profile:** the automation editor offers the current pool or a standalone provider profile and limits harness, model and reasoning choices to what the running machine can use. A project that requires a cluster pool refuses a standalone automation profile instead of replacing it silently.

## 2.366.24 — 2026-12-09

- **Kiro profiles can sign in with an API key:** when adding a Kiro profile in Settings → Connections, choose **API key** instead of AWS IAM Identity Center, then use **Sign in** and paste the key. Kiro checks the key before it is saved, so a mistyped key is refused. The key stays in a private file on that machine, never goes to twins or the relay, and reaches Kiro only as `KIRO_API_KEY` in its environment; **Sign out** deletes it.

## 2.366.23 — 2026-12-09

- **A team turn that already stopped without a result no longer sends an error report:** when a team member's turn ended with an unknown outcome, for example after a restart, the team tells its group that the member stopped and offers /retry. If that turn's message still waited in the member's conversation, the conversation later refused it with "Assignment is not executable (uncertain)" and sent an automatic error report. The message is still dropped and never run again, but this is now an expected stop, like a cancelled request, and no report is sent.

## 2.366.22 — 2026-12-09

- **A Claude organization spend limit is a warning, not an error report:** when Claude answered "You've hit your org's monthly spend limit", the message was shown as an error and sent an automatic error report, because the check for a used-up plan limit did not allow the apostrophe in "org's". It is now treated like any other used-up usage limit: the conversation shows it as a warning, with no error report.

## 2.366.21 — 2026-12-09

- **The sign-in card works when the browser was last controlled by someone else:** when a browser waiting for sign-in was already under human control, the card assumed that human was you and read the sign-in step without taking control. If another person, or an earlier session of yours, held control, the card failed with "Only the controlling human can use the sign-in card" and sent an automatic error report. The browser's session details now say whether you hold control, so the card takes control first and then shows the sign-in step.

## 2.366.20 — 2026-12-09

- **Acting in a conversation while it reconnects no longer sends an error report:** sending a message, opening tools, compacting, or changing the harness while the conversation's connection was briefly down showed "Conversation is not connected yet" as an error and sent an automatic error report. It is now a warning that asks you to try again in a moment; the conversation reconnects on its own and the unsent message stays in the composer.

## 2.366.19 — 2026-12-09

- **GPT-6 Luna and GPT-6.1 Terra are back in the Pi model list and in automatic routing:** both were hidden on 4 December together with the older Sol and Astra releases, although neither has a newer release. They can be picked again, and automatic routing uses Terra for the lighter task levels.

## 2.366.18 — 2026-12-09

- **Making a dashboard over all your projects from Home works again:** creating one from Home's Dashboard tab failed with "A dashboard over all your projects needs one of them to run in" and sent an automatic error report, because the request did not say which project the dashboard runs in. The creator now has a "Runs in project" choice listing your projects, and the dashboard runs in the one you pick. A request that names no project now gets that message back as a refusal, with no error report.

## 2.366.17 — 2026-12-09

- **An automation form whose machine does not answer no longer sends an error report:** opening or editing an automation that belongs to another machine loads that machine's subscription pools for "Run with pool". When the machine did not answer in time, the app showed a toast and sent an automatic error report, although saving already refuses with "Subscription pools could not be loaded. Reopen the form to retry." That message now shows under "Run with pool" as soon as the load fails, and no error report is sent.

## 2.366.16 — 2026-12-09

- **Pausing or resuming an automation that runs on another machine keeps its secrets:** turning on or off a scheduled task or webhook that another machine runs failed with "Selected secrets are not attached to a shared project" and sent an automatic error report when that machine had attached its own secrets to it. Only a secret newly chosen from this machine still has to be attached to a shared project.

## 2.366.15 — 2026-12-09

- **A Pi profile taking over a pool turn keeps the turn's model:** when a Pi turn moved to another Pi profile in a subscription pool, for example after Z.ai answered "Insufficient balance", the pool chose the conversation's default model or the first model the profile holds, even when that profile could run the model the turn was already using. The pool now keeps the turn's model when the profile holds it and holds no configured fallback model.

## 2.366.14 — 2026-12-09

- **A Pi profile in a subscription pool runs a model it is signed in to:** when a Pi turn moved to a pool's Pi profile, the pool kept the turn's model, or used the default model, even if that profile was not signed in to the model's provider. The turn then failed with "Configure openai-codex in Pi profile … on this node" and sent an automatic error report. The pool now picks one of the profile's own models. A Pi profile with no model signed in on this node is skipped, and the pool tries its next account.

## 2.366.13 — 2026-12-09

- **A Pi conversation no longer picks a subscription pool's Claude accounts:** Claude no longer runs in Pi, but a Pi conversation could still pick a pool's Claude account, or a pool made only of Claude accounts. The turn then failed with "No compatible default model for claude" and sent an automatic error report, without trying the pool's other accounts. Pi now leaves Claude accounts out when it chooses a pool and its members. A pool with only Claude accounts is not used for Pi, and the turn runs as if no pool were chosen.

## 2.366.12 — 2026-12-09

- **Pi conversations that last used a Claude model run again on a subscription pool:** a Pi conversation whose saved model was a Claude model (chosen before Claude stopped running in Pi) failed every pool turn with "Model unavailable in Pi" and sent an automatic error report. The turn now starts from the model the conversation opened on, the same as a turn without a pool, and saves that model for the next turn.

## 2.366.11 — 2026-12-09

- **A signed-out Google Antigravity is no longer reported as an error:** when Antigravity was not signed in on a machine, each turn sent an automatic error report, although the message already tells the person to sign in under Settings › Harnesses › Google Antigravity. A missing sign-in is now a warning that keeps the message waiting, the same as a signed-out Antigravity profile.

## 2.366.10 — 2026-12-09

- **A team turn that runs out of plan usage is no longer reported as an error:** when a team's Chief or member stopped because its account had used up its plan (for example "You've hit your weekly limit"), the machine sent an automatic error report, even though the team already tells the person the turn stopped and why. A used-up plan is now logged as a warning, the same as in ordinary conversations. Other failures, including per-model rate limits, are still reported.

## 2.366.9 — 2026-12-09

- **Automatic model choice picks the cheapest model that is good enough:** Bob Auto ranked the signed-in models by their highest score for the task level, so small questions and status checks often ran on the most capable and most expensive model. It now keeps a conversation on its current agent and picks the cheapest model there that meets the level's minimum score. A new conversation starts with the cheapest model across all agents. When no model meets the level, the highest score leads, and a model with no benchmark for the level only leads when nothing else qualifies. A conversation moves to another agent only when its own agent has no model that meets the level.

## 2.366.8 — 2026-12-09

- **A webhook with its own model keeps working after the background agent changes:** a webhook that names no agent ran on whatever the background agent was at the time of the call, even when its chosen model belonged to another agent. After a machine's background agent became Claude, a webhook saved with a Pi model failed every call with "Provider must be claude". A webhook or schedule that names no agent now runs on the agent its model belongs to (the background agent first, when it offers the model), and says plainly when no agent here offers it.

## 2.366.7 — 2026-12-09

- **Deleting or editing a waiting message with an attachment works after a move:** a message queued with a picture or file before its conversation moved into a worktree (or queued on another machine) keeps the attachment's old path. Deleting it, or a failed edit that added attachments, refused with "Queued attachment path is invalid". The attachment is now removed by name from this machine's attachment folders, the conversation's and the project's; a path outside an attachments folder is still refused.

## 2.366.6 — 2026-12-09

- **Respond from Members & Work, stop periodic re-renders, and search in Connect services:**
  - Active tasks in **Members & Work** (especially `waiting for human`) now include a **Respond in Chat →** button to jump directly to Team Chat where you can answer or approve.
  - **Members & Work** no longer redraws every 4 seconds when nothing changed, and preserves scroll position and focused inputs.
  - Added a live search bar to the **Connect services** modal to filter secrets, MCP servers, skills, and saved browser logins.

## 2.366.5 — 2026-12-09

- **"Only mine" no longer hides a conversation whose message is still waiting:** a conversation counted as yours only once one of your messages had started, so a conversation whose first message was queued (or kept being retried) disappeared under **Only mine**. A waiting message now makes it yours straight away.

## 2.366.4 — 2026-12-08

- **Cleaner team chat header, sub-team chiefs in Members & Work, threads loader, and scroll-to-bottom button:**
  - Removed the redundant top team selector on phone and the role selector dropdown above the chat input (members are still addressed with `@role`).
  - Placed the active team name right next to the **Teams** title on phone.
  - Added a centered loading indicator when Threads are loading, and a floating scroll-to-bottom (`↓`) button in the chat when scrolled up.
  - Linked sub-teams' Chiefs now appear under the parent team's **Members & Work** list (and Chat side panel) so you can see who leads each sub-team and jump straight to it.

## 2.366.3 — 2026-12-08

- **Switching a conversation to another AI keeps it in its folder:** switching a conversation to another AI starts a new part of it. With "new conversations get a worktree" on, opening that part made a fresh worktree, which leaves out the attachments folder, so the conversation quietly moved out of the folder it ran in, and its waiting message failed with "no such file or directory" for its picture (2.366.1 now finds such pictures in the project folder). The new part now stays in the folder the conversation already ran in.

## 2.366.2 — 2026-12-08

- **Releases publish again after the team alerts update:** the Alerts bell in the Teams sidebar is now built as SVG nodes instead of markup, and the per-browser marker of the last team message read uses a named key like the other display preferences. Neither changes what you see; 2.366.0 and 2.366.1 were not published because these two checks failed.

## 2.366.1 — 2026-12-08

- **A message sent with an image as a conversation starts in a new worktree now runs:** the first message was saved, with its image, in the project folder before the conversation moved into its worktree. The worktree copy leaves out a large attachments folder, so the image was not there and the message failed with "ENOENT: no such file or directory, realpath …" each time it was tried. A queued message now also finds its attachments in the project folder.

## 2.366.0 — 2026-12-08

- **Team alerts, unread tracking, reply-to, and sidebar upgrades:**
  - Pending team approvals, access requests, automation requests, and clarifications now appear in the Inbox under **Needs you** (and count toward the waiting badge), in a new **Alerts** section with icon at the top of the Teams sidebar, and access requests also notify the team's Telegram group.
  - Each team in the left sidebar now shows its unread counter and an animated working indicator whenever work is running or queued.
  - Team chat visually highlights unread messages with an **Unread** divider and a **Mark all as read** button, adds a **Reply** action on messages to quote and reply in context, moves **+ New** next to the **Teams** header with a team search input, and centers the conversation loading spinner with higher visibility.

## 2.365.5 — 2026-12-08

- **A busy cluster member no longer slows every machine it shares projects with:** when another machine changed who runs a conversation, renamed one, marked it done or classified it, the change named no project. So each one marked every project's conversation list as changed and told every peer to fetch every shared project's conversations again. On the homeserver a busy Contigos machine did that about 50 times a minute: it rebuilt ~550 lists a minute, its event loop stayed at 100%, pages waited up to a minute for the board and the Running list, and the Mac kept seeing it as "not answering". These changes now reach only the project the conversation belongs to, and a batch of changes rebuilds each list once. Changes that come from another machine, or from Bob and the board, no longer ask peers to fetch this machine's conversations again.
- **The Secrets list names where a shared secret goes:** a row said only "Shared with other nodes". It now names the cluster when every member receives the secret, or "machine (cluster)" when only that machine does, counting direct grants and the shared workspaces and projects the account is attached to.

## 2.365.4 — 2026-12-08

- **Team chat deduplication and Chief naming:**
  - Reports, automations and sub-team answers posted to the default Telegram group are no longer shown a second time in the team chat below the request's answer.
  - Messages sent from the app to a team with a default Telegram group no longer appear twice while sending.
  - The team's Chief now displays as `<Name> (chief)` when given a name (for example `Splinter (chief)`), and redundant leading `chief:` prefixes are stripped from group messages and conversation titles.

## 2.365.3 — 2026-12-08

- **A signed-out Google Antigravity profile no longer sends an error report:** when a turn's Antigravity profile was not signed in on this node, the page showed "Sign in to Antigravity profile … on this node" as an error and reported it. It is now a warning, as for a Claude or Codex sign-in the provider refused; the message stays queued until the person signs in again.

## 2.365.2 — 2026-12-08

- **The team chat's Send button is an arrow icon:** on a wide screen it was a "Send" text button beside the round microphone and paperclip. It is now a round arrow, as on a phone, and still reads "Send" to screen readers and on hover.

## 2.365.1 — 2026-12-08

- **Choose each team member's harness and model in the team's settings:** Channels & Settings now has a Members' agents card with a row for every member, the Chief first. Pick the harness, model and effort, or Auto to let Bob choose, and save. The change applies from the member's next turn. Before, only the Chief could change a member's model, through an approval card.
- **The report link moved to Channels & Settings:** it sat in the Telegram tab, although it does not need Telegram. The Telegram tab now holds only the bot, your account and the linked groups.
- **Editing a team member's connections works again:** turning a member's terminal, browser or MCP servers on or off in its connections, and granting an MCP server a member asked for, failed with "UNIQUE constraint failed: personal_assistants…", because the change was saved as a second assistant instead of updating the member.

## 2.365.0 — 2026-12-08

- **Automations & teams start folded in the Inbox:** the group at the bottom of the Inbox list, which holds one folder per team and automation, is now folded by default, so a long list of schedules no longer pushes down under your own conversations. Its heading shows how many folders it holds and opens or folds it like Scheduled, Earlier and Done; once you open or fold it, this browser keeps your choice.

## 2.364.4 — 2026-12-08

- **An offline browser machine is no longer an error report:** when the browser panel or the sign-in card refreshed a browser whose machine was away, the app showed "Browser node is unreachable. Its browser is not moved to another node." in the panel and also sent an automatic client error report. The panel and the card still say so in place, and nothing is reported.

## 2.364.3 — 2026-12-08

- **A team turn whose message the Guardian redacted no longer fails:** when the Guardian removed a secret value from a team request before the agent saw it (for example a secret label that matched a stored value), the agent answered normally, but Joint Bob looked for the original wording in the conversation, did not find it and stopped the team with "Assistant response could not be confirmed". The turn is now also confirmed by the message as the Guardian redacted it.

## 2.364.2 — 2026-12-08

- **Cancelling a team request no longer sends a "turn failed" error report either:** 2.364.1 stopped the conversation queue from reporting a cancelled member's waiting message, but the team itself still reported "Team chief turn failed" for the same stop. When the request was cancelled, that is now logged as a warning and nothing is reported. Other failed team turns are still reported.

## 2.364.1 — 2026-12-08

- **Cancelling a team request no longer sends an error report:** when a person cancelled team work while that member's message still waited in its conversation queue, the waiting message was refused with "Assignment is not executable" and an automatic server error report was sent. The cancelled message is now dropped with a warning and nothing is reported. If team work is refused for another reason, the message now names the assignment's state.

## 2.364.0 — 2026-12-08

- **Attach files in a team's chat:** the paperclip beside a team's message box attaches up to 5 files of at most 10 MB each. The team's machine keeps them in the team's project, and the member who takes the message reads each file, including the full text of a text file such as `.md`. With a Telegram group, the group sees the files by name only. A file sent to the group on Telegram reaches the team the same way, and a `.md` document is now read as text even when Telegram labels it only as bytes. You can hand a setup guide to the Chief and it proposes the members it describes.

## 2.363.49 — 2026-12-08

- **A team's Chief no longer shows "thinking" for hours after a restart:** when a restart cut off the start of a message an automation or team had sent to a conversation, that message waited for a person to edit or cancel it. Nobody watches a team member's own conversation, so every later team request queued behind it and showed "Chief is thinking…" indefinitely. Such a message is now set aside with a note in the conversation, never sent again, and the next one runs. A message a person typed still waits for them.

## 2.363.48 — 2026-12-08

- **A used-up subscription usage limit is a warning, without an error report:** when a turn stopped because the subscription had run out (for example "You have hit your ChatGPT usage limit (pro plan). Try again in ~5389 min.") and no other pool account could take over, the conversation showed the message as an error toast and sent automatic client and server error reports. It now shows the same message as a warning, and nothing is reported. A model's short-term rate limit is still reported.

## 2.363.47 — 2026-12-08

- **A machine that stops waiting for the relay's decision model no longer causes an error report:** when a machine asked its relay for a decision-model or Guardian answer and then gave up (its own time limit or a dropped relay connection), the relay cancelled the request and reported "Unhandled POST /api/cluster/v2/decision-model/ask AbortError: This operation was aborted". The relay now ends the request quietly. Answers that reach the machine are unchanged.

## 2.363.46 — 2026-12-08

- **"I'm signed in" before the sign-in finished no longer sends an error report:** when you confirmed a browser sign-in while the website still showed its login form or had not reached the signed-in page, Joint Bob correctly kept the browser paused and said so in the panel, but it also showed an error toast and sent an automatic "Login could not be verified; browser remains paused" error report. The sign-in card and the browser panel still explain what happened; the toast and the report are gone.

## 2.363.45 — 2026-12-08

- **Going over an attachment limit is a warning, without an error report:** picking, pasting or dropping a fifth image, a seventh file or a file over 4MB showed "Attach no more than 4 images." (or the matching message) as an error toast and sent an automatic error report. It now shows the same message as a warning, and nothing is reported. A file the browser cannot read is still an error.

## 2.363.44 — 2026-12-08

- **A long Telegram message split in parts no longer breaks an emoji at the cut:** when a long answer or app message had no space or line break near Telegram's limit, the cut landed at a fixed position and could fall inside an emoji, leaving a broken character at the end of one part and the start of the next. The cut now moves back to the start of that character, so 😀, 👩‍💻 or a flag reaches the group whole.

## 2.363.43 — 2026-12-08

- **Call a team member with @ in the team chat:** typing `@` in a team's message box lists its members, and the list narrows as you type. Arrow keys move, Enter or Tab picks and Escape closes. A message that starts with `@role` goes to that member, as choosing it in the picker above the box does, and `@chief` reaches the Chief.
- **A long message from the app reaches the team's Telegram group in parts:** Telegram takes at most 4096 characters, so 2.363.42 refused a longer message. It is now posted to the group in several messages, and the team reads it whole.

## 2.363.42 — 2026-12-08

- **A team message too long for Telegram says so, without an error report:** a team with a default Telegram group posts every message you send from the app to that group, and Telegram takes at most 4096 characters per message. A longer message failed with "Telegram did not take the message: Bad Request: message is too long" and an automatic error report. Joint Bob now checks the length first: the message stays in the box and a warning says how long it is and asks you to shorten it or send it in parts.

## 2.363.41 — 2026-12-08

- **A change sent while the relay is briefly down says to check it, without an error report:** when the relay or a proxy in front of a machine could not reach it for a moment (as during a restart) and answered a change such as **Run again** on a team request with a bare "HTTP 502", the app showed an error toast and sent an automatic error report. It now shows the connection notice and asks you to check whether the change took effect. The change is never sent twice.

## 2.363.40 — 2026-12-08

- **A rate-limited model no longer raises an error report from the Git dialog either:** when the Git dialog asks the model which pending files a conversation changed and the provider refuses with a rate limit (or the model stalls), the dialog already said so in its status line, but the app also raised an error toast and sent an automatic error report. It now only says it in the dialog.

## 2.363.39 — 2026-12-08

- **A rate-limited model no longer raises an error report from the Git tab:** when you open a conversation's Git tab, Joint Bob asks the model which pending files that conversation changed. If the provider refused with a rate limit (or the model stalled), the tab already fell back to showing every pending change, but the app also raised an error toast and sent an automatic error report each time the tab refreshed. That failure is now quiet; the tab simply shows all pending changes.

## 2.363.38 — 2026-12-08

- **Starting your next message past a finished answer's background tasks no longer raises an error report:** when Claude had answered but kept running background tasks, Joint Bob stops them so your queued message starts at once. If the conversation had just been opened, that deliberate stop was reported as "Prompt queue failed … Stopped its background tasks to run your next message". It is now treated like every other stop that makes way for a queued message.

## 2.363.37 — 2026-12-08

- **Merging a worktree of a project that has symlinks no longer fails with a server error:** the merge check copies the project's Git files to a separate folder to run the tests, and that copy cannot hold symlinks or submodules. It stopped with an unhandled error, after it had already marked the merge as running, so a retry then said verification was running or interrupted. The merge now refuses before it starts, with a message telling the agent to finish with a pull request instead, and the same merge can be tried again.

## 2.363.36 — 2026-12-08

- **Stopping a Claude turn on a Mac no longer fails with "kill EPERM":** when a queued message interrupted a Claude turn that had just finished, macOS refused the stop signal because the finished Claude process was not cleaned up yet, and the queued message failed with an error report. Joint Bob now treats that answer as a process group that has already stopped.

## 2.363.35 — 2026-12-08

- **Merging a worktree no longer fails with "no such file or directory" while a test run in it cleans up:** the merge lists the worktree's files and then reads each one. When a command in the worktree removed a file in between, such as a test build folder it deletes when it finishes, the merge stopped with a server error. A file that disappears during the scan now counts as gone, the same as a file that was not there.

## 2.363.34 — 2026-12-08

- **Testing a team memory folder that is not a full path no longer files an error report:** in the New team wizard and a team's Storage settings, **Test connection** with a relative folder such as `team-memory` showed "Use a full folder path" beside the button, but the app also raised an error toast and sent an automatic error report. A setting the place refuses is now shown only beside the button.

## 2.363.33 — 2026-12-08

- **A Claude conversation deleted while a turn was finishing no longer logs "Could not refresh completed harness session":** when a run's worktree was removed right after its last turn, the transcript could vanish between the check that it exists and the read of its contents. The refresh now treats that conversation as gone, as it already did when the file was missing at the first check.

## 2.363.32 — 2026-12-08

- **A busy machine no longer fails Claude turns with "Could not verify claude on this node":** every Claude turn, conversation summary and sign-in status check waited for the same sign-in lock, even when the saved token was valid for hours. On a busy machine the lock was taken almost all the time, and a waiter gave up after 15 seconds, so team Chiefs and other turns failed. A token that already lasts the turn is now used without the lock; only moving an old sign-in and renewing a token still wait for it.

## 2.363.31 — 2026-12-08

- **Teams can have sub-teams:** in a team's **Channels & Settings**, **Sub-teams** links another team on the same machine, for example an RnD team under your main team. The main Chief can then hand work to the sub-team's Chief, who runs it with its own members and memory and answers back. The main Chief reviews the answer and replies to you, and a copy goes to the sub-team's own Telegram group. A question from the sub-team reaches you through the main Chief, and your answer goes back to it in the same conversation. The main Chief can also read the sub-team's memory. A sub-team stays a team of its own: what you ask it directly is answered in its own chat and groups. Links go one way only, so work can never go round in a loop.

## 2.363.30 — 2026-12-08

- **A Mac whose Xcode license is not accepted gets a clear worktree message instead of a server error:** macOS's git refuses to run until `sudo xcodebuild -license` is accepted, and sending a worktree's changes then failed as an unhandled server error. It now answers with a message telling the person to accept the license in Terminal on that Mac and try again.

## 2.363.29 — 2026-12-08

- **The server log names why a Claude or Codex sign-in could not be checked, without quoting the provider:** 2.363.28 logged the failure's message, which can carry text from the provider's answer. The log now gives only a fixed reason such as `network`, `http-500`, `token-too-short` or `authority-busy`, and a test checks that the provider's answer stays out of the log.

## 2.363.28 — 2026-12-08

- **A Claude or Codex sign-in that cannot be checked now leaves its reason in the server log:** when a sign-in could not be refreshed for a reason other than a rejected sign-in, for example a network failure or a token that expires too soon, the conversation showed "Could not verify … on this node" and the real reason was lost. The server log now keeps that reason.

## 2.363.27 — 2026-12-08

- **Moving a conversation while its owner is still sending a queued prompt no longer reports an error:** the machine that owns the conversation refuses the move until that prompt has gone out, and the machine asking for it already shows "Wait for the current queue dispatch to finish before transferring". The refusal was treated as a server failure and raised an error report each time; it is now an ordinary refusal.

## 2.363.26 — 2026-12-08

- **Several teams can keep their memory in one git repository:** each team now writes only its own folder, `teams/<team id>/`, and GitHub backups go there too. When another team pushed in between, the change is made again on top of it instead of being refused or overwriting it. A team that kept its memory at the repository's top level moves it into its folder with its next change.
- **The New team dialog no longer covers its fields on a phone:** the memory step's fields and **Test connection** slid under **Back** and **Next** on a short screen; the dialog now scrolls instead.

## 2.363.25 — 2026-12-08

- **An automation's report no longer closes a team approval that waits for you:** a webhook or schedule reporting to the team runs under its owner's account, and the team took it as the owner sending new instructions. That closed the approval card still waiting for you, so the Chief posted a wrap-up and pressing **Approve** afterwards did nothing. Only a message from you now closes it.

## 2.363.24 — 2026-12-08

- **A Mac waking from sleep no longer reports "The request timed out":** a browser could send a request on a connection it opened just before the Mac slept. On waking, the server closed that connection as stale and answered "Request Timeout" without the app ever seeing the request. Reads now treat that answer like no answer yet and ask again, and background housekeeping stays quiet, instead of raising an error message and an error report.

## 2.363.23 — 2026-12-07

- **Opening a conversation whose worktree has not reached this machine yet no longer reports an error:** a worktree's files and its conversation's details travel to each machine separately, so for a moment a machine can know the conversation's worktree without having its files. The conversation now shows "Can't open this conversation: Worktree is not synchronized on this node. Trying again…" and opens once the files arrive, instead of raising an error message and an error report on every retry.

## 2.363.22 — 2026-12-07

- **Telegram has its own tab in a team:** the team's bot, your Telegram account, its groups and the report link moved out of **Channels & Settings** into a **Telegram** tab (also in the phone menu).
- **A linked Telegram group can be unlinked:** each group has **Unlink** (click twice). The bot says so in the group and leaves it, and the team stops answering there. If it was the team chat, the app's chat goes back to the direct path.
- **The team's Telegram and settings pages no longer jump to the top or flash empty:** the team's live updates no longer redraw them, and a redraw keeps where the page was scrolled to. The Telegram page shows "Loading Telegram…" while it loads, and a pressed button shows it is working until the action finishes.

## 2.363.21 — 2026-12-07

- **What automations and teams start has its own place, out of To review:** the Inbox lists one folder per assistant team and one per schedule or webhook under **Automations & teams**, with how many of its conversations are new. Those conversations no longer fill **Running**, **To review** or Home's counts, and opening one reads it, so they need no marking done. They still come to **Needs you** when they wait for you (a step to approve, a question, a stopped auto respond).
- **In a project's conversation list, automation runs are one Automations group at the end,** closed until you open it, and they no longer count in the project's running and review badges. It replaces the **Show automations** switch. In the Inbox grouped by project, a project's automation and team conversations are one line at its end.

## 2.363.20 — 2026-12-07

- **A cluster can have more than one assistant team:** **+ New team** now offers every cluster you are in, even one that already has a team on this or another machine, and the team picker lists them all. Each team gets its own project, members, Telegram bot and memory. Before, a cluster held one team per machine, and asking for another said "Every cluster you joined already has a team". Existing teams are kept as they are.

## 2.363.19 — 2026-12-07

- **Saving a cluster's sharing on a twin no longer fails because of a team's project:** when one machine hosts an assistant team, its twin listed the team's project among the projects it could share, so every save on the twin ended with "twin … could not finish sharing: Peer returned 403". The machine that owns the projects now ignores its team projects and projects it has deleted when a twin saves, and still refuses a twin that tries to share one of them.
- **Bob's pushes and automatic replies no longer carry your name:** when Bob nudged a conversation to continue, restarted a stuck turn, or the automatic responder replied, the message showed your name and the conversation counted as one you wrote in, so it appeared under "Mine". These messages now name no author; they still run with your access. A push that includes your own instructions keeps your name.
- **A waiting automatic reply shows its Auto badge:** a browser that connected while an automatic reply was still queued listed it under your name, without its badge, until it started.

## 2.363.18 — 2026-12-07

- **Opening a file link no longer fails while an agent is clearing temporary folders:** when a file link has to be found by name across the project, a folder that an agent removed during the search is skipped. Before, the search failed with a server error and sent an error report.

## 2.363.17 — 2026-12-07

- **A webhook's team report now carries what the run found:** when a webhook that leaves its agent on the default reported each run to a team, the Chief got no answer to read and could only say the run succeeded with nothing to review. The run now records the agent it used, so the Chief reads the run's answer, such as an error explanation, and writes the note from it.

## 2.363.16 — 2026-12-07

- **Tapping Approve or Reject in a team's Telegram group now shows that it worked:** Telegram shows a short note ("✅ Approved and applied", "❌ Rejected", or why the tap was refused), and the buttons are replaced by a line naming who decided, so the same choice cannot be tapped twice. Confirm and Dismiss on a team question work the same way.

## 2.363.15 — 2026-12-07

- **A conversation two machines claim no longer sends an error report when you try to write in it:** sending a message or changing a setting in a conversation whose ownership is in conflict is refused with a warning, and the banner names the other machine so you can choose Take ownership. Before, the same refusal showed as an error and was reported.

## 2.363.14 — 2026-12-07

- **A form the automation editor refuses is said in the editor, without an error report:** when saving an automation is refused, for example a conversation title with an empty or unclosed `[placeholder]`, the reason still shows under the form, but the app no longer also raises an error toast and sends an error report.

## 2.363.13 — 2026-12-07

- **A table an agent sends as code is readable in Telegram too:** when an answer wrapped its table in a code block, Telegram still showed it as raw `|` and `**`. A code block that holds only a table now becomes a bold header line and one bullet per row, like any other table.

## 2.363.12 — 2026-12-07

- **Saving an automation with a pool this machine no longer has says so instead of failing as a server error:** when an automation's saved pool was deleted, or someone other than its creator picks one of their own pools for it, saving is now refused with "choose another pool" instead of failing as a server error and sending an error report. The same applies to the auto reply pool and to moving an automation to another machine.

## 2.363.11 — 2026-12-07

- Phone model menus keep their borders visible and refresh when models arrive; Pi models shared through a relay pool can be picked without signing in on this machine.
- Removing a folder in the app no longer makes late file events flood its watcher and force a full rescan.

## 2.363.10 — 2026-12-07

- **An automation's reports have their own place, with instructions:** the Run tab has a **Report each run** card with the team, the Telegram group, and a new **How to report** box. What you write there, such as "post only when there are new errors, as a short list with counts", goes to the team's Chief with every report from that automation, and the Chief follows it when it writes the note.
- **The project filter fits the sidebar and is shared with Projects:** the Inbox's project picker wraps and keeps its menu inside its column, and Projects uses the same saved choice of projects.

## 2.363.9 — 2026-12-07

- **An automation's reports go to the Telegram group you choose:** in an automation's Run tab, after choosing the team under "When a run ends, report it to", **In the Telegram group** picks which of the team's linked groups gets the Chief's note about each run. Only that group gets it. The default stays the team chat group, or every group when the team has none.

## 2.363.8 — 2026-12-07

- **A team asks for a sign-in in Telegram:** when a team member's browser stops at a sign-in page while working on a request from a Telegram group, the team replies to that request in the group, for example "finops needs you to sign in to console.aws.amazon.com", with a link that opens the sign-in in the app. Your password goes to the browser there, never through Telegram. Without an address Telegram can open, the reply says to open the conversation in Joint Bob.

## 2.363.7 — 2026-12-07

- **A GitHub App token that cannot be issued names the real reason behind a proxy:** on a machine running Node 22 that reaches the internet through a proxy, the message for a refused GitHub App token (for example when creating a worktree) showed Node's "EnvHttpProxyAgent is experimental" warning as the reason. It now shows GitHub's answer or the network error, such as "fetch failed (ECONNREFUSED)".

## 2.363.6 — 2026-12-07

- **Creating a worktree while GitHub refuses a GitHub App says why instead of failing as a server error:** when a GitHub App account attached to the project cannot get a token, creating a worktree is now refused with the reason, such as `HTTP 401`, instead of failing as a server error and sending an error report. The same applies to other requests that need the token.

## 2.363.5 — 2026-12-07

- **A GitHub App account GitHub refuses no longer breaks Bob or the control center:** reading the decision model's key for Bob, the control center's system messages, its display agent and Guardian's Laya rules also asked GitHub for an App installation token. When GitHub refused one, each of them failed, and the control center's system messages were sent as an error report. Reading one key no longer asks GitHub for anything.

## 2.363.4 — 2026-12-07

- **"Only conversations I'm in" keeps the notifications you turned on:** with the setting on (the default), a conversation with no recorded author, such as one from before authors were kept, sent no notification even when you had turned its notifications on. Only a conversation other people wrote in and you did not is kept quiet now.
- **Fewer agent runs in tests:** test machines no longer ask an agent to name each conversation after a turn, so tests that count agent runs see only the runs they made.

## 2.363.3 — 2026-12-07

- **A GitHub account filled in wrong says what to fix:** saving a GitHub account whose App private key was not an RSA key failed as a server error and was sent as an error report. The save is now refused beside the Save button with "GitHub App private key must be a valid RSA private key: paste the whole .pem file GitHub downloaded for the app, including its BEGIN and END lines". The other GitHub account checks (App and installation IDs, SSH key format, owners, SSH host, git access) are refused with their message the same way.
- **Conversations another machine runs can be marked reviewed or done from the Inbox:** Select → Mark reviewed and Mark done skipped them, and their row had no menu. Both actions now work from Select and from the row's menu; renaming, deleting, moving, pinning and filing them stay with their own machine.

## 2.363.2 — 2026-12-07

- **A GitHub App that GitHub refuses says why:** when GitHub would not issue a token for a GitHub App secret account, or could not be reached, conversations using it failed with only "Could not obtain GitHub App installation token for …" and the failure was sent as an error report. The message now ends with GitHub's answer or the network error, for example "GitHub App token request failed (HTTP 404)" when the App is no longer installed on the account, or "fetch failed (ENOTFOUND)" when the machine is offline. It is logged as a warning rather than reported, because the fix is in the App's settings on GitHub or in the secret account, not in Joint Bob.

## 2.363.1 — 2026-12-07

- **Tables in Telegram answers are readable:** Telegram cannot show tables, so a table in an answer used to arrive as a code block full of `|` and `**`. Each table now becomes a bold header line and one bullet per row, with bold text and links working inside it.

## 2.363.0 — 2026-12-07

- **A conversation names itself:** after a turn, the agent that ran it gives the conversation a short title and one of your labels, unless you already named or labelled it. It is asked separately, so the conversation never sees the question, and your own title or label is never replaced. Choosing "Unclassified" yourself counts as a choice.
- **Only mine:** the Inbox's filters (on the phone, the desktop column and Show all) and a project's conversation list have an "Only mine" choice that keeps only the conversations you wrote in. Both lists share the one choice, and the phone's Filter counts it.
- **Filters on a phone's project list:** a project's conversations on a phone have a Filter button beside the search, with a count of the filters in use. It opens the project's filters, which were only reachable from the project's ⋯ menu before.
- **Notifications only for conversations you're in:** Settings → Notifications has "Only conversations I'm in", on unless you turn it off. Notifications and the completion sound then come only from conversations you wrote in, not from other people's. A conversation's "Notify me" switch says so when this keeps it quiet.
- **Ready to type:** a conversation opened with a mouse or trackpad puts the cursor in the message box, so you can type without clicking it first. On a touch screen the keyboard stays closed until you tap the box.

## 2.362.20 — 2026-12-07

- **A refused secret account form no longer raises an error report:** when the server refuses a secret account (for example a Cloudflare account with a variable Cloudflare accounts do not take), the reason shows beside Save as before, without an extra error toast and without sending an error report. The remaining refusals while saving an account (a missing website origin, a new variable added without its value while editing, a certificate that does not match its key) are also refused with their message instead of failing as a server error.

## 2.362.19 — 2026-12-07

- **A turn on a relay's Claude or ChatGPT sign-in waits while the relay updates:** when the machine holding a shared subscription was getting ready to restart for an update, a turn that used it failed at once with "Could not use … through the relay: Server update in progress" and was sent as an error report. The turn now waits for the relay to come back, the same way it already waited while the relay was restarting, for up to five minutes.

## 2.362.18 — 2026-12-07

- **A secret account with a variable its type does not take says what to fix:** saving, for example, a Cloudflare account with a variable name Cloudflare accounts do not support failed as a server error and was sent as an error report. The save is now refused with a message that lists the variables a Cloudflare account takes and points any other variable to a Custom account. Every other rejected secret account (a wrong label, variable name or variable for its type) is likewise refused with its message instead of failing as a server error.

## 2.362.17 — 2026-12-07

- **A connection that drops mid-update no longer stops the page with an error:** when the connection to Joint Bob broke while a conversation or the conversation list was receiving an update, for example a laptop going to sleep or changing network, Safari could pass the update on cut short. The page then failed with "JSON Parse error: Unterminated string" and sent an error report. It now reconnects and reloads the conversation, so nothing from the cut update is lost.

## 2.362.16 — 2026-12-07

- **A team in Telegram marks your message as seen instead of replying "accepted":** when the team takes a request in its Telegram group, it now puts 👀 on your message rather than posting "accepted; queued for … This confirms acceptance, not that work has started." Only the answer is posted.
- **Typing "/" in a team's Telegram group offers the team's members:** the menu lists each member's role, then /status, /cancel, /retry and /help. A bot that came from an assistant could still show that assistant's old menu (such as /bob) in groups; the team's menu now replaces it there too, and is set again when Joint Bob starts.
- **Long messages on a phone keep the composer buttons in view:** when a message wraps to several lines, the buttons move to a row below it.

## 2.362.15 — 2026-12-07

- **A team's Telegram group can be the same chat as the app:** in a team's Telegram settings, choose **Make it the team chat** for a linked group (the first linked group is chosen by itself). What you write in the team's chat in the app is posted to the group as "Your name (app): …" and the team answers it there, exactly as a message written in the group, so "Only messages addressed to it" applies in both places. The app shows what people say in the group with their names. With a team chat group, the answers of the team's automations, such as a daily report, are posted to the group as well; without one they stay in the app. Anyone in a linked group can now talk to the team without enrolling; approving live changes still needs an enrolled member.

## 2.362.14 — 2026-12-07

- **Deleting a conversation two machines both claim tells you what to do:** when two machines had each taken the same conversation, deleting it failed as a server error ("Conversation ownership is conflicted; writes are fenced") and was sent as an error report. The delete is now refused with a warning: open the conversation and choose Take ownership, then delete it. Nothing is removed until then.

## 2.362.13 — 2026-12-07

- **A team request that ends with a text file no longer fails:** when a message to a team ended with an attached text file, or an automation's message ended with a blank line, the member did the work but Joint Bob could not find the message in the conversation afterwards. The request showed as stopped with "Assistant response could not be confirmed" and was sent as an error report. Joint Bob now finds the message as it was sent.

## 2.362.12 — 2026-12-07

- **Attach files in an assistant's chat:** the assistant page's message box has an Attach button. Pick up to 4 images and 6 other files, 4 MB each, the same as a conversation's message box. They show above the box, where each can be removed, and are sent with the message; files alone are a message too. The assistant gets them as a conversation does, and the chat lists their names under the message.

## 2.362.11 — 2026-12-07

- **A slow phone connection is no longer reported as an error:** when the app opened on a phone with a slow connection, the machine had already answered but the answer took longer than the app waits to download, and this was reported as "The request timed out". It now shows the usual "No connection to Joint Bob" notice and sends no error report. A machine that does not answer in time is still reported.

## 2.362.10 — 2026-12-06

- **The buttons in a phone's message pill no longer overlap:** in a team's chat the microphone's focus ring ran into the send button and over the edge of the message pill. The ring now stays inside each button and the pill leaves room around them. The new microphone in a conversation's message box on a phone is a quiet round button like Attach, with the same room.

## 2.362.9 — 2026-12-06

- **Settings → Voice:** choose how this computer turns recordings into words and which engine reads replies aloud, for the app, team chats and Telegram. Speech to text can be Whisper on this computer, OpenAI (gpt-4o-transcribe, gpt-4o-mini-transcribe or whisper-1) or ElevenLabs, with the language set to English, Hebrew or automatic. Replies can be spoken by Kokoro on this computer, OpenAI (gpt-4o-mini-tts, with a choice of voice) or ElevenLabs. Choosing this computer's engine downloads and installs it right away. OpenAI uses the OpenAI secret account attached to the project or its workspace.
- **Hebrew replies are spoken:** Kokoro speaks only English, so a Hebrew answer now goes to OpenAI or ElevenLabs when the project has a key, even when Kokoro is the chosen engine. A team can still choose its own engine and OpenAI voice in its settings.
- **Record into the message box:** the message box has a microphone, like a team's chat: hold it, or tap to start and stop. The recording is transcribed by the engine chosen in Settings → Voice, and the words are added to the box so you can read them over before sending.

## 2.362.8 — 2026-12-06

- **Sending other instructions closes the Chief's waiting proposal:** when the Chief proposed changes to the team and you answered with different instructions instead of Apply or Reject, the proposal card stayed on screen and the Chief's turn kept waiting. Your new message now closes the proposals that were waiting for your decision, so the card goes away and the Chief continues from your new instructions. Proposals waiting for someone else stay.

## 2.362.7 — 2026-12-06

- **The team chat on a phone:** the team picker above the chat is gone from the Teams page (the Teams place at the bottom chooses the team), and every message has a round avatar with initials beside it: yours on the right, the member's on the left.
- **The microphone is let go:** pressing the microphone again while the browser was still opening it started a second recording that was never stopped, so the phone kept the microphone in use. A second press now cancels, only one recording can run, and leaving the page releases the microphone.
- **A team chat that cannot load says so:** when the first load of a team's conversation failed, "Loading the conversation…" stayed for ever and Threads stayed empty. It now shows the error and tries again by itself; a slow team machine is asked again only after it has answered, so waiting requests no longer pile up, and a team with a long history builds only the requests it shows.
- **A stopped turn says why as well as what failed:** the reason a member stopped is shown again under its error.

## 2.362.6 — 2026-12-06

- **A voice message the team machine cannot transcribe is a warning, not a reported error:** when the team's machine has no local voice and no ElevenLabs key, or a recording holds no words, the team chat now shows the reason once as a warning. Before, it showed twice and was sent as an error report.
- **The Telegram panel's Confirm button no longer fails the release checks:** its helper was named like the browser's own confirm box, which the check for native dialogs refused, so 2.362.5 was not published. Its changes ship in this version.

## 2.362.5 — 2026-12-06

- **Linking a team to Telegram is a guided set of steps:** the Telegram panel now shows three numbered steps (the bot, your own Telegram account, the groups), says that the bot must be added to a group first and that only an enrolled account can link one, shows the `/bind` command with a Copy button and a readable expiry time, lists linked groups by name, and shows Confirm by itself once Telegram answers. Before, a step that did not work did nothing visible.
- **The team bot answers setup steps in Telegram:** `/start` and `/bind` now get a reply saying whether the step worked and what to do next, including when the sender is not enrolled yet, the code has expired, or the group is not linked yet. `/bind@bot CODE` is accepted, and the bot says in the group when it has been linked.

## 2.362.4 — 2026-12-06

- **A team member's turn that stops now says why:** when a turn ended with an error, the conversation showed only "stopped without a result" and the error was dropped. The error is now kept, shown under the request as "couldn't answer: …", and written to the log.

## 2.362.3 — 2026-12-06

- **Pressing a button in a team's chat shows that it was taken:** Stop, Cancel, Dismiss, Run again, and the buttons on approval and access cards now show a spinner and take no second press until their action is done. Before, nothing changed until the conversation refreshed, so a press looked lost.

## 2.362.2 — 2026-12-06

- **The Telegram panel says to connect the team's bot first:** before a bot is connected, the panel showed only a token field, with no sign of how to link groups. It now explains that linking groups and enrolling people come after the bot is connected.

## 2.362.1 — 2026-12-06

- **Replies to the Chief's own posts reach the Chief, with the post in view:** a report's note or an announcement the Chief posted to a Telegram group was not kept as one of the team's conversations. A reply to it was ignored when the team answers only what is addressed to it, and otherwise answered without the post. Each such post now starts its own conversation in its group, so a reply continues it.

## 2.362.0 — 2026-12-06

- **The Chief posts to any of the team's Telegram groups:** a team can be linked to several groups, and an answer goes only to the group it was asked in. Ask the Chief to announce something in another group, or in all of them, and it can now see the team's groups and post to the ones it chooses.
- **Creating a team shows that it is working:** after "Create", the page now shows a spinner with "Creating your team…" until the team opens, instead of looking idle for a few seconds.
- **A sent message no longer shows twice:** in a team's chat, a message could appear twice for a few seconds after sending, once as "Sending…" and once as sent. The "Sending…" copy now goes as soon as the sent one appears.

## 2.361.15 — 2026-12-06

- **A team's memory in Amazon S3 works on machines without the AWS command-line tool:** testing or using an S3 bucket for a team's memory or its backups failed with "aws could not run: spawn aws ENOENT" where the `aws` tool was not installed. Joint Bob now talks to S3 itself, signing each request with the secret account's keys, the same way it uploads backups.

## 2.361.14 — 2026-12-06

- **Repair sync with the twin offline says so:** pressing "Repair sync" while the other machine could not be reached failed with "fetch failed" and sent an error report. It now shows a warning that the twin did not answer and to try again when both machines are online, and nothing is reported.

## 2.361.13 — 2026-12-06

- **A machine that is offline no longer stops you from creating a team:** when another machine of a cluster could not be reached, the Teams page would not create a team there and said every cluster already had one, even when the cluster had none. That cluster is now offered, marked "(a machine is offline)", and you are asked to confirm, since the offline machine may already host a team for it.

## 2.361.12 — 2026-12-06

- **"+ New team" with nothing left to create is a notice, not an error:** when every cluster you joined already has a team, or you have no cluster yet, the button now shows that as a warning. It was shown as an error and sent as an error report.

## 2.361.11 — 2026-12-06

- **The release number beside the logo is kept for offline use:** the file that shows it was missing from the files the app stores for offline use, so 2.361.10 was not published. It is included now, and this version also brings everything listed under 2.361.10.

## 2.361.10 — 2026-12-06

- **A freeze report now says what held the app:** "The app stopped responding for several seconds" said only how long the app was held and how busy the processor was, so a freeze where it was waiting on something, such as the database, could not be traced. While the app is held for five seconds or more, a small watchdog now asks it which code is running and writes the answer to `performance.jsonl` as `stall_stack`, beside the freeze. Asking pauses nothing, and a computer waking from sleep is not asked.
- **The release number sits beside the logo in every navigation layout:** the tree, dock, command and top layouts now show the running version next to Joint Bob, as the classic layout already did.

## 2.361.9 — 2026-12-06

- **A turn stopped as stuck is no longer reported as an error:** when a turn has no input or output for 30 minutes, Joint Bob stops it and tells the conversation to carry on. That stop was also reported as "Prompt queue failed … This operation was aborted" and shown as an error on the page. It is expected, so it no longer is.

## 2.361.8 — 2026-12-06

- **A Mac waking from sleep no longer reports a freeze:** macOS keeps the app's clock running while the computer sleeps, so on waking it looked as if the app had stopped responding for the whole sleep, and it sent "The app stopped responding for several seconds". On a Mac, time the app spent only waiting is now logged as sleep in performance.jsonl and not reported. A real freeze is still reported, and every freeze line now says how much of it the app spent waiting.
- **Pausing a webhook stops calls already on their way:** a call that arrived just before the webhook was paused could still start its conversation, and its worktree, once setup finished. It now stops and is recorded as cancelled. Run now still works on a paused webhook.

## 2.361.7 — 2026-12-06

- **Report to a team's Chief:** a team has a report link (Channels & Settings → Report link). Anything that can send a POST, such as a script or a CI job, tells the Chief that something happened. The Chief writes a short note that is posted to the team's Telegram groups and kept in the team's "Reports" conversation. Send plain text, or JSON with `message`, and optionally `from` and an `id` so a repeated send counts once.
- **Automations can report each run to a team:** in a saved automation's Run tab, "When a run ends, report it to" picks a team hosted on the same machine. When a run ends, its answer or error goes to the Chief, who posts a note to the group.
- **The Chief hears back about work it passed on:** the Chief can make a one-time report-back link for work it hands to another agent, an automation or a person. When the result is posted to it, the Chief gets it with what the work was about and tells the group.

## 2.361.6 — 2026-12-06

- **Disconnect a team from Telegram:** the team's Telegram panel has a Disconnect button. It removes the bot, its webhook, its bound groups and its stored token, and keeps the team and the people who enrolled their Telegram identity.
- **Deleting a team disconnects its bot:** a team connected to Telegram could not be deleted, and there was no way to disconnect it. Deleting a team now disconnects its Telegram bot first.
- **Choose what the team answers in a Telegram group:** only messages addressed to it (a /role call, a mention of the bot, or a reply to one of its messages), or the whole conversation as before. Set it in the team's Telegram panel.

## 2.361.5 — 2026-12-06

- **Deleting a team no longer stops its machine:** when a team was deleted, or someone lost access to it, while its page was open, the page's live updates could be sent after their connection had already been closed, and Joint Bob on that machine exited with "write after end". The connection now just closes.
- **A conversation deleted moments earlier no longer breaks a twin's sync:** a machine still listed a just-deleted conversation for a short while, so the list it gives its twin failed with "no such file or directory". It now leaves that conversation out.

## 2.361.4 — 2026-12-06

- **A team's link looks the same in every navigation layout:** on a wide screen, a team's link (/teams/…) kept the bottom dock, top bar or tree of the layout you chose, with an empty column beside it and no list of teams. The team page now always shows its teams down the side and the chosen team beside them, and the rest of the app keeps your layout.

## 2.361.3 — 2026-12-06

- **A stopped Claude turn says it was stopped:** when something outside Joint Bob ended Claude, the error read "Claude exited with code 143" after whatever Claude's end-of-session hooks printed, so a failing hook looked like the cause. It now says the exit code means Claude was sent SIGTERM (or whichever signal an exit code above 128 stands for).

## 2.361.2 — 2026-12-06

- **Deleting a team no longer stalls on work it is not doing:** a team was refused with "This team has work in progress" whenever any of its requests was still marked open, including ones left waiting or queued that nothing was running. Deleting a team now cancels its unfinished work and stops any turn that is really running, then removes it. A team still connected to Telegram is still refused until it is disconnected.

## 2.361.1 — 2026-12-06

- **No Delete for a team shared with you:** a team reached through another cluster it is shared with showed a Delete team button that could only fail. The button is gone there; the team is deleted from its own cluster.

## 2.361.0 — 2026-12-06

- **A team on a phone is easier to use:** the Teams page has larger type, a see-through bar at the bottom with Teams, Threads, Chat and Settings in place of the row of tabs at the top, and gentle animations (fewer when the phone asks for reduced motion).
- **Speak to a team:** the microphone in a team's chat records a voice message (hold it, or tap to start and tap again to send). The team's machine turns it into words and sends them as your message, marked as a voice message.
- **A voice message is answered aloud:** the answer to a voice message is read back in the team's own voice and plays once by itself; the text stays in the chat.

## 2.360.3 — 2026-12-05

- **An agent signs in with you in the chat, not the browser:** when an agent had no saved sign-in for a site, it handed you the whole browser to sign in, which is hard to use on a phone. It now reads the sign-in form itself and asks you in the chat for what the site wants (an ID number, a username, which way to get a code, then the code) and fills it in. A password is still never asked for in the chat; it goes through the secure sign-in card. The browser opens only when that fails, for example on a CAPTCHA.

## 2.360.2 — 2026-12-05

- **A team's late answer shows at the bottom of its chat:** an answer was drawn under its question, so a briefing that took half an hour to answer appeared above everything said since and was easy to miss. Each answer is now its own entry at the time it arrived, headed with the request it answers.

## 2.360.1 — 2026-12-05

- **A team's sign-in carries over to its next request:** a browser profile made in one of a team's conversations belonged only to that conversation, so a later request, which runs in a new conversation, could not use it. The Chief answered "Your existing browser profile isn't shared with this conversation" instead of fetching what was asked. A profile made in a team's conversation now belongs to the whole team, and profiles made before this release are shared with their team once. You can still unshare one in Settings → Browser → Profiles, and it stays unshared.
- **A team's link opens as the team:** on a phone, a team's link (/teams/…) opened on the Inbox and moved to the team only once it had loaded, and it showed the app's tabs along the bottom. It now opens straight on the team, without the tabs.
- **Install a team on your phone:** a team's page now offers to install that team as an app of its own, even when Joint Bob itself is already installed. Its icon opens the team's chat.

## 2.360.0 — 2026-12-05

- **Share a team with other clusters:** a team was visible only in the one cluster it was created in. Its Channels & Settings tab now has a "Shared with" list of the clusters the team's host machine belongs to. Tick a cluster and every machine and person in it gets the team in full: they see it in their team list, send it work, read the answers and get its conversations. Only the administrator of the host machine can change the list, the team's own cluster always stays ticked, and unticking a cluster removes the team there at once without deleting anything. Deleting a team stays with its own cluster. As before, a team's Members, Memory and Storage tabs open only on its host machine.

## 2.359.3 — 2026-12-05

- **A team briefing no longer stops silently when the members wrote a lot:** when the members' results together passed 20,000 characters, the coordinator stopped without writing its answer and without saying so in the chat, so a finished briefing showed four completed members and nothing else. The coordinator now takes ten times as much, and when even that is passed it continues from a shortened copy of each long result instead of stopping. A run that already stopped this way needs Run again.

## 2.359.2 — 2026-12-05

- **Agents sign in by themselves unless you turn it off:** the Sign-in codes switch in Settings → Browser is now on by default, so agents read a one-time code from your email or ask you for it in the conversation without stopping the browser first. An agent that has website credentials attached to its conversation is also left to sign in with them, even when the sign-in form is on a different address than the saved one, and hands the sign-in to you only when it has no credential that fits or the site rejected it. An agent with no credentials still gets the sign-in card straight away, and CAPTCHA and wrong passwords still wait for you. Turn the switch off to get the earlier behaviour back.

## 2.359.1 — 2026-12-05

- **A Pi turn can move to a pool's Claude or Codex account held on another machine:** when a Pi conversation's turn moved to such an account in a cluster's subscription pool, and the machine running the conversation had no Claude or Codex sign-in of its own, the turn failed with "No compatible default model for claude". The machine looked for a model to switch to only among the models it could run itself. It now also looks at the models Pi knows for that provider, because the pool account's own sign-in runs them, so the turn continues on that account.

## 2.359.0 — 2026-12-05

- **Agents can complete sign-in codes themselves:** a new switch in Settings → Browser → Sign-in codes, off by default. When it is on, a site's one-time code no longer stops the browser for you. The agent reads the code from your email when the site offers that (on a team, by asking the member that has the mailbox), or asks you for a text-message or authenticator code in the conversation, and types it only into the site that asked for it. CAPTCHA, wrong passwords and taking control still wait for you. It applies to agents and browsers on that machine, and only an administrator can change it.
- **Teams choose where their memory lives:** a new Storage tab in the team workspace, and a Memory step when you create a team. Memory can live in a folder (optionally a git repository you push to with a GitHub secret), in S3 (only a bucket with versioning turned on is accepted), in Google Drive, or in Postgres. A place must pass a connection test before it is saved, and switching copies all current memory there. A change that cannot be copied stays saved and is retried. Only the machine's administrator can pick a custom folder path.
- **Team memory backups:** add backups to GitHub, S3 or Google Drive, each with its own secret and an hourly, daily or weekly schedule, plus Run now. Each backup is a dated copy of all memory.
- **Daily memory check:** once a day, and on Check now, the team's stored memory is compared with its history without any AI. Missing or changed files are rewritten, stray files are reported, and every folder gets an up-to-date INDEX.md.
- **Short-term memory per member:** each member keeps its own short list of recent notes, shown only to that member at the start of its work. You set how many notes and how many days they last in the Storage tab. The Memory tab shows each member's notes, and you can remove them.
- **Long-term memory folders and search:** memory topics can sit in folders, and the Memory tab groups them by folder and has a search box that matches names, descriptions and text.

## 2.358.16 — 2026-12-05

- **A team member's sign-in or code request shows in the team's chat:** when a member's browser stopped at a sign-in, a text-message code or an approval it must not answer itself, the card for it went to the member's own conversation, which nobody opens. The team's coordinator said to complete it in the card, but the team chat had none. While the team is working, each such request now shows in the team chat with the member's name and what it needs. **Open the sign-in** shows the live page there: type the code into the page, choose **Done**, and the member carries on. The code goes to the browser, not into the chat.

## 2.358.15 — 2026-12-05

- **Moving a rewound Pi conversation no longer loses it:** since 2.358.11, a Pi conversation that was open and had been rewound to before its first message (a retry on another subscription account does this) was moved as an empty new conversation, and the original, whose messages were still saved, was deleted. Moving or copying it now stops with "This conversation was rewound to before its first message; send a message before moving or copying it" and leaves the conversation where it was. A new conversation you have not written in yet still moves as an empty new conversation.

## 2.358.14 — 2026-12-05

- **Done and the card's details work on every card:** in a project with more than 500 conversations, the Inbox and Home showed cards for older conversations, but opening one said "Conversation not found" and pressing **Done** failed with the same error. The board lists every conversation, but these actions looked the conversation up only among the project's 500 newest. They now look it up in the same full list, so details, **Done**, **Answer** and **Push it on** work on every card.

## 2.358.13 — 2026-12-05

- **A team's long answers show in full in its chat:** the team chat showed only the first 6,000 characters of an answer and did not say anything was missing. A morning briefing with sections for four sources showed the first two; the other two were stored but never shown. The chat now shows the whole answer. Another machine of the cluster that is told the request ended still gets at most its first 10,000 characters, which is all an earlier release accepts.
- **A team's chat link opens the Teams page:** the **Team Chat** link in a team's settings, `/team/<id>`, opened the full app. It now opens the Teams page with that team's chat, and a home-screen shortcut for a team opens there too. The settings link still opens the team's settings in the app.

## 2.358.12 — 2026-12-05

- **No error report when the machine misses a control renewal:** while you work in a conversation yourself, the page renews your control of it every 20 seconds. When the machine froze for about 45 seconds, the relay answered a renewal with "HTTP 502" for it, and the page showed an error and sent an error report. A renewal the machine does not answer is now only logged in the browser console. The next renewal asks again well before your control lapses after a minute. Refusals from the machine itself, such as someone else being in control, are still shown.

## 2.358.11 — 2026-12-05

- **A Pi conversation you just opened can be moved or copied:** moving or copying a new Pi conversation to another project before you had sent it anything failed with "Fork transcript could not be listed". The copy was written as a conversation with no messages, which conversation lists never show. It now arrives in the chosen project as an empty new conversation.

## 2.358.10 — 2026-12-05

- **A Claude conversation you just opened can be moved or copied:** moving or copying a new Claude conversation to another project before anything was written in it failed with "ENOENT: no such file or directory". It now arrives in the chosen project as an empty new conversation.

## 2.358.9 — 2026-12-04

- **A team's side panel is easier to read:** the panel beside a team's chat ran its conversations, the team name, every member and every connected account together in one list, and a member with several sign-ins took a line for each of them. It now has three titled groups, **Conversations**, **Members** and **Automations**, and the team's name is at its top. Each member shows its name and role on one line, then one line for its connected accounts (for example "✓ 3 connections", each one named when you point at it), and a button for each account still missing. Long conversation titles stay on one line.

## 2.358.8 — 2026-12-04

- **Automatic updates wait for a team to finish its work:** an automatic update restarted the machine while a team's coordinator was writing a scheduled evening briefing. Its members had all answered, but the coordinator's turn ended with "Request was aborted", its follow-up questions were marked uncertain, and the briefing never arrived. Team turns are not resumed after a restart, because resuming could send messages twice. Automatic updates now wait while a team turn or a member's task is running on the machine, check again every three minutes, and install once the team is idle. A team that stays busy holds an update back for at most three hours. **Update now** still updates at once.

## 2.358.7 — 2026-12-04

- **The turn an update interrupted always picks up again before the messages queued behind it:** after an update restarts the machine, the interrupted turn resumes on its own. A page that reconnected first could start the conversation's next queued message at the same moment. When that message reached the agent first, the resumed turn failed with "Claude session is busy" or "Cannot change settings while Claude is working", and the interrupted work was never continued. Queued messages in that conversation now wait until the interrupted turn has picked up and finished, then run in order. **Start now** on a queued message still stops the resumed turn as before.

## 2.358.6 — 2026-12-04

- **A waiting message no longer fails when an update resumes the turn before it:** after an update restarted the machine, the turn it had interrupted resumed while an open page started the conversation's next waiting message on the same agent. When the resumed turn reached the agent first, the message failed with "Claude session is busy" and the machine sent an error report. A waiting message that another turn reaches the agent before now stays in the queue and starts once that turn ends.

## 2.358.5 — 2026-12-04

- **A Pi conversation moved to a machine that is not signed in to its model's provider opens again:** the conversation kept its saved model (for example GPT-6 Sol from a subscription pool on the machine it came from), the new machine had no sign-in for that provider, and opening it failed with "No API key for …". The page asked again every second and stayed on **Connecting… Opening this conversation on** that machine, with the history out of reach. A conversation that already has a history now opens without that model; pick a model this machine can run before the next message. A new conversation whose model has no sign-in still fails with the reason.

## 2.358.4 — 2026-12-04

- **An agent's worktree merge while the project is on another branch is a refusal, not an error report:** when the project folder's checkout was on a branch other than `main`, an agent's `merge` stopped with "Local integration requires the project checkout on main; no branch was switched" as a server error and sent an error report. It now gets the same message as a refusal, and nothing in the project changes.

## 2.358.3 — 2026-12-04

- **No error report after a conversation opens on a reconnect:** the page tells its machine how long each conversation took to open. When the connection was lost during an open, for example a laptop going to sleep, and the conversation only became ready on a reconnect more than 10 minutes later, the machine refused that time with "Invalid timing" and the page sent an error report. Such an open measures the lost connection, not the open itself, so the page no longer sends it.

## 2.358.2 — 2026-12-04

- **Three machines that are all twins now share every project between all three:** with three of your machines paired as twins of each other, a project owned by one of them was synced between the owner and each of the other two, but not between those two. A conversation started on one of them never appeared on the other, so moving it there ended in "Can't open this conversation — Conversation not found", and its files and names reached the other machine only through the owner, or not at all while the owner was off. The two machines now tell each other which of the owner's projects they both hold and sync those directly: conversations, their history, names and files. Earlier conversations follow within a few minutes of all three machines running this release. A machine that does not have the project from its owner still does not get it this way.
- **Settings → error reports:** the options under **Send errors to ntfy** line up with the card's hint and switch again and keep their spacing, on wide and phone-width screens.

## 2.358.1 — 2026-12-04

- **A conversation's actions from an Inbox row work while its project's list loads:** Rename, Fork, Move or copy and the other conversation actions in an Inbox row's menu open the conversation first. When its project's list was still loading, or the conversation was older than the newest ones that list keeps, the action stopped with "That conversation is no longer listed" and sent an error report, though the conversation was there. The action now waits for the list, and looks in the full list for an older conversation. A conversation that is really gone says so once, without an error report.

## 2.358.0 — 2026-12-04

- **A Teams page:** open `/teams` to see only your teams, from every machine of your clusters, with the chosen team's chat beside them. The address names the team you open (`/teams/<id>`), so the page can be bookmarked or put on a phone's home screen; the app icon's shortcuts and the sidebar's ⋯ menu also open it. On a phone the list comes first, and Back returns to it from a chat.

## 2.357.9 — 2026-12-04

- **A team's scheduled automations post in the team chat:** a schedule approved for a team member ran as that assistant alone, outside the team, and failed with "Assistant could not classify this message", so the briefing never arrived. Each run now starts a new conversation in the team chat, named after the schedule and the day, and the team does the work from there.

## 2.357.8 — 2026-12-04

- **A machine that answers only now and then no longer keeps a project's folder empty:** 2.357.0 stopped waiting for a machine this one had never reached. A machine reached through a slow relay still held the project up: part of its file list arrived, the rest kept timing out, and the folder stayed empty. Such a machine is now skipped while it is not answering, as long as the full file list of a machine that already uses the built-in file sync is here. Its remaining files are compared when it answers again.

## 2.357.7 — 2026-12-04

- **Merging a worktree made on a machine without Git history is refused with a reason:** a worktree copied from a project folder that had no `.git` there has no Git commit to start from. An agent's local merge of it failed with an internal error; it now gets a clear refusal pointing to Merge to project in the app.

## 2.357.6 — 2026-12-04

- **Taking over a workspace conversation no longer fails while file sync is busy:** before a conversation moves to this machine, the page checks every second which of its workspace's files are still arriving. When file sync was busy for more than two seconds, for example during a long scan, one check failed with "File sync worker did not answer pending within 2 s", the takeover stopped and an error report was sent. That check now shows "Checking files…" and is asked again a second later; the takeover still goes ahead after two minutes at most, as before.

## 2.357.5 — 2026-12-04

- **Settings search results open on a phone:** tapping an error setting now opens Notifications, and a setting named in both a group heading and a checkbox appears only once in search results.
- **Phone controls stay usable:** the Settings header and composer focus fit on small screens, and Automations has its own phone tab.
- **Automation drafts keep their original date:** bookkeeping updates no longer make an old run look new again.

## 2.357.4 — 2026-12-04

- **A conversation reviewed on one machine stays reviewed on your other machines:** a conversation whose transcript is on another machine lists here from its record, and its last activity was taken from the record's last change. That record also changes for bookkeeping, such as hiding an automation's past runs or linking a worktree or task, so after such a change the conversation waited for review again on this machine only, though it had been reviewed where it ran. One machine had 31 such conversations. It is now judged by when it was created, the only activity its record shows, so a review made on another machine keeps covering it.

## 2.357.3 — 2026-12-04

- **Twins pass on only what reached them through a cluster:** 2.357.0, which was never published, also passed a twin's own projects on to this machine's other twins. Those projects already travel by twin sharing between the two machines concerned, and the extra copy made a machine refuse later conversation records from its twin. A twin now passes on only the projects other machines share with it through a cluster.

## 2.357.2 — 2026-12-04

- **A background result that cannot start no longer retries every second:** when a command a conversation waited for finished but the conversation could not start its next turn, for example because Claude was signed out on the machine, the result stayed queued and was tried again on every wake-up, about once a second while anything else ran. Each try checked the sign-in again and showed the error on every open page of the conversation; one conversation repeated this 15,000 times in four hours. It now waits a minute between tries, and a new message from the person tries it again at once.

## 2.357.1 — 2026-12-04

- **A subscription profile can be shared while it is in use:** **Share for automation** and **Make private** were refused with "This profile is busy. Wait for its current turn to finish." whenever any turn ran on the profile, which for a profile in daily use was most of the time, and each refusal sent an error report. Sharing only decides who may start a turn on the profile, so it now changes at once; a turn already running continues, and making a profile private stops other people's automations from their next run, as before.

## 2.357.0 — 2026-12-04

- **Twins now get the projects other machines share with you:** a project that someone else owns and shares with one of your machines through a cluster used to stay on that machine only; your other twin machines got just the projects you own. A twin now passes such a project on to its twins: the project, its files, its conversations and what the owner records about it. A change to a file made on any of your twins reaches the owner through the twin that is in the cluster. When the owner stops sharing the project, it leaves your twins too. Passing on goes one step only, and the owner's secrets are not passed on.
- **A project's folder no longer stays empty because one machine cannot be reached:** before a machine starts syncing a project, it collects the list of files from every machine that shares it. A machine it had never been able to reach, such as a cluster member behind a relay it is not admitted to, held this up for good, and the project's folder stayed empty with no error shown. Such a machine is no longer waited for once another machine's full list is here. A machine it has exchanged lists with before is still waited for.

## 2.356.12 — 2026-12-03

- **Workspace cleanup explains a copy it cannot compare:** some files, such as build output and private files, are never sent to other machines, although a workspace's saved baseline lists them. A machine without them answered the hourly cleanup with an error and an error report each time. It now gives the reason, and the cleanup shows it and keeps the workspace, as before. The same holds for a workspace with a file too large to save, or of a kind that cannot be saved.

## 2.356.11 — 2026-12-03

- **A slow workspace creation no longer loses files:** copying a large project on a busy machine can outlast the browser's connection, and the browser then asks again. The second request started a second copy into the same folder, and the one that failed deleted files under the other, which ended in "ENOTEMPTY: directory not empty" or in a workspace with most of its files missing. The repeated request now waits for the copy already running.

## 2.356.10 — 2026-12-03

- **An automation can be moved to another machine again after a restart:** a call whose run was cut off when its machine restarted stays recorded as running, and one such record was enough to refuse every later transfer with "Wait for active runs to finish before transferring". Only a run that is really going now holds a transfer.
- **Transferring an automation during a run no longer raises an error:** the editor says to wait for the run, without an error message or an error report. When the automation itself handles error reports, that report used to start another run, which refused the next try as well.

## 2.356.9 — 2026-12-03

- **Workspace cleanup stays calm while a workspace is still being copied:** the hourly cleanup asks the other machines about their copy of a workspace. A machine that did not have all of its files yet, or had private files in it, answered with an error and an error report. It now gives the reason, and the cleanup shows it and keeps the workspace.

## 2.356.8 — 2026-12-03

- **A machine that drops while sending a file no longer stops this one:** opening or downloading a file held by another machine, or a request about your own project made from a machine you signed in to, could exit the whole node with "Error: aborted" when the other machine's connection closed partway. The transfer is now just cut off, and the file can be opened again. A conversation copy being fetched from another machine is protected the same way.

## 2.356.7 — 2026-12-03

- **The scheduler stops on an unreadable task again:** 2.356.6 made the scheduler skip a stored task it could not read. That release was never published: the skip hid the fault that the existing startup repair of schedules saved without a harness reports and fixes, so it is taken out.

## 2.356.6 — 2026-12-03

- **Two busy machines no longer show each other as offline every few seconds:** a machine that answered again after a single failed request restarted the whole catch-up with it (sign-ins, skills, queued deliveries, quick notes, assistants, automations). On two loaded machines that load caused the next failure, and the pair went on dropping and returning thousands of times a day. The catch-up now starts at most once every two minutes for one machine, with one more at the end of that time for what later returns owed.
- **A request that fails while the machine answers others does not mark it away:** this already held for a request that ran out of time. It now also holds for one that lost its connection.

## 2.356.5 — 2026-12-03

- **A link that drops while Git sorts a conversation's files no longer raises an error:** finding which files a conversation changed takes the agent a while, so a short outage of the project's machine often cut it off. The Git tab then shows every change, as it already did, and Git review says the machine did not answer, both without an error message or an error report.

## 2.356.4 — 2026-12-03

- **A busy machine returns from long-polling to WebSocket:** a machine that fell back to long-polling on a relay tested WebSocket again only at a moment with no request in flight. A machine with steady sync and open conversations never had one, so it stayed on long-polling for hours and its peers saw it drop in and out. The test now waits for a quiet moment for one more interval at most, then goes ahead.
- **Waking without a network no longer moves a machine to long-polling:** the first relay attempts after a wake failed because the network was not up yet, and that was read as WebSockets being blocked. Failures that mean there is no network at all now leave the transport as it was.

## 2.356.3 — 2026-12-03

- **The Git tab and Git review stay calm while the project's machine is away:** they already showed that the machine did not answer, but also raised an error message and an error report. The reason is now shown in place only, and the changes appear when the machine answers the next refresh.

## 2.356.2 — 2026-12-03

- **A team chat shows the same feed wherever you open it:** on the machine that hosts the team, the chat stopped updating for good once its live updates dropped, which a phone does whenever the app is put away or the network changes, so old approval cards stayed on screen. It now keeps updating and follows the live updates again. Access requests and automation requests, shown only on the host before, appear on the cluster's other machines too; automation requests can be decided there, and access requests are answered on the host.
- **Team members give browser logins back:** a member's browser stayed open for up to two hours after its task ended, so a later task answered that the login was "open in another conversation". The browser now closes when the task ends, and the saved login stays signed in. It stays open while you watch or drive it, or while it waits for you to sign in. A task no longer takes a login from another task that is still running, and the member's own other conversations no longer show as blocking it.
- **A team member works on several tasks at once:** up to three, each in a different team conversation. Before, one long task held up everything else asked of that member. Tasks that need the same browser login still take turns.

## 2.356.1 — 2026-12-03

- **A conversation's changed files are found on another machine:** the agent on the machine that holds the project works out which files a conversation changed, but a page on another machine gave up after 30 seconds with "The operation was aborted due to timeout". It now waits as long as it does for any other agent answer. A machine that does not answer a Git request is also said plainly instead of as an unhandled error.

## 2.356.0 — 2026-12-03

- **Choose Full Auto or lock an agent:** a new conversation starts on Full Auto, which compares models across the subscriptions you are signed in to. Pick an agent to keep automatic model and effort selection inside it; a model you pick yourself stays pinned.
- **The Git tab and Git review stay calm without a repository:** on a project that is not a Git repository they showed the reason in place and also raised an error message and an error report, again on every refresh of the tab. The reason is now shown in place only, and so is a conversation with too many pending files to sort.

## 2.355.5 — 2026-12-03

- **Scheduled runs no longer fail at cleanup:** a run with "Clean up after run" finished its work and was then marked failed with "Automation worktree … still has active work; it was retained", because the end of the turn was announced a moment before the conversation counted as idle. The announcement now follows, so the worktree is removed and the run succeeds.
- **Workspace cleanup is on for every node:** the hourly cleanup (idle workspaces are removed, unmerged edits are saved in Git first) was opt-in and never ran on nodes where nobody ticked the box. It is now on unless someone switches it off in Settings → Workspace cleanup.
- **Teams appear after signing in:** a page opened while signed out asked for the team list at once, kept that refusal, and then showed "Unauthorized" with an empty team list until it was reloaded. The list is now read after sign-in, and a read that failed is tried again. The signed-out page also no longer asks for system messages every minute.

## 2.355.4 — 2026-12-03

- **A team conversation opens from another machine:** opening a Pi team member's conversation on a machine other than the team's failed with "No API key for …", because the open did not look at the subscription pool the team runs on. It now uses the pool of the assistant's owner, as the team's own turns do.

## 2.355.3 — 2026-12-03

- **A schedule a team approves no longer stops every other schedule:** it was saved without the agent it runs on, and the machine then failed to read its whole list of schedules, so none ran. Team schedules now name their agent, one saved without it is repaired when the machine starts, and saving a schedule without an agent is refused.

## 2.355.2 — 2026-12-03

- **A pool no longer swaps a routed model for a costlier one:** when automatic routing picked a model from a provider that no member of the subscription pool holds, the pool switched to its first member before the turn started, and could run that account's first listed model. Routing now tries the models whose provider a pool member holds before the others.

## 2.355.1 — 2026-12-03

- **Automation runs are pushed until their task is done:** a scheduled or webhook run that opens its own conversation and has no auto respond of its own is told to go on, up to 10 times, until the agent says the task is done. Work another run or a person already did counts as done. A run that still is not done fails as "Not completed" and leaves its automation on. A run whose message Guardian holds back, or whose budget is spent, fails at once instead of being pushed.
- **A blocker is not the end of a run:** the agent is sent back to get past it before the run gives up, and auto respond on automation runs no longer stops for a timeout, a busy machine, a pending release or a merge conflict.
- **Runs survive restarts and updates:** a run cut off by a restart is picked up again and told to inspect the current state first, and a resume after an update waits for a busy sign-in instead of giving up. Runs that had already stopped are left alone.
- **Bob waits for busy conversations:** he stopped looking after about two minutes when background work was still running; he now keeps looking for six hours.

## 2.355.0 — 2026-12-03

- **Publish an error where your team will see it:** review a conversation failure or a recent system error, choose a saved Teams, Slack, ntfy or HTTPS destination, and send the redacted summary. Existing automatic reporting is unchanged.
## 2.354.40 — 2026-12-03

- **A message Guardian holds back is a warning:** when Guardian stopped a message to Claude, Kiro or Antigravity, such as on a machine with no Jev or Laya to check it, the page showed the block as a warning and also sent an error report. It now shows only the warning. Guardian still blocks exactly as before, and the message stays queued with the reason on it. Any other failure is still reported.

## 2.354.39 — 2026-12-03

- **Only a restarting sign-in machine is waited for:** a refusal from Claude or OpenAI that happened to contain the words "This node is starting" would have been taken for a restart and the request repeated. It now passes through at once.

## 2.354.38 — 2026-12-03

- **Skills in a worktree show after "/":** a conversation in a worktree listed the project folder's skills and commands instead of its own folder's. The list and the Skills dialog now read the folder the conversation runs in.
- **A skill added to the folder shows the next time "/" is typed:** the list was read once per conversation, so a skill added to the working folder afterwards never appeared.
- **Pi loads skills added to the working folder:** an open Pi conversation kept the skills it started with until `/reload`. It now reloads before a message when the folder's skills or commands changed.
- **Automations explain a missing project:** with no project available, the automation editor said how to add or share one and offered Retry.
- **Claude sign-in status says what was found:** Settings showed whether the saved Claude sign-in is ready, was refused, or could not be checked. A sign-in that could not be checked no longer asks the person to sign in again.
- **The cluster map is compact:** a cluster of up to three machines drew a shorter map, and the map kept its room beside the inspector.

## 2.354.37 — 2026-12-03

- **A team's machine that is restarting is said in place:** while the machine hosting a team restarted or was away, the open team chat on another machine showed an error and sent an error report on every check. The chat now says the machine is not answering and updates when it is back. Other failures are still reported.

## 2.354.36 — 2026-12-03

- **A turn waits for a restarting sign-in machine:** a message sent while the machine holding the group's sign-in was restarting failed at once with "Could not use claude through the relay: This node is starting". The turn now waits for that machine to be ready, as it already did when the machine did not answer at all.

## 2.354.35 — 2026-12-03

- **Attaching a saved login to a team member checks access:** only a login that the member's conversation can already use on this machine can be attached.

## 2.354.34 — 2026-12-03

- **A refused sign-in is a warning:** when the provider no longer accepted a profile's saved sign-in, the message "Sign in to … again on this node" also sent an error report. It now shows a warning, and the message still stays queued until you sign in again. A sign-in that could not be renewed for any other reason is still reported.

## 2.354.33 — 2026-12-03

- **The conversation uses the window's width:** on a wide window the thread stayed in a 760 px column with empty space on both sides. The column is now 1100 px, and text runs its full width beside the tables.
- **Table columns keep whole words:** a narrow first column in a reply's table broke its words two letters a line. Cells now break only between words.

## 2.354.32 — 2026-12-03

- **A sign-in machine out of reach is a warning:** when a machine was offline or the relay holding its sign-in did not answer for five minutes, the message that was waiting sent an error report. It now shows a warning. The message still stays queued with the reason on it. Any other failure is still reported.

## 2.354.31 — 2026-12-03

- **One ring on the team's reply box:** focusing "Message your team" on the phone drew a second, square ring around the text field inside the rounded composer. The composer's own ring remains the only focus mark.

## 2.354.30 — 2026-12-03

- **The Chief can answer "what is the status?":** it was refused when reading work it had handed out for an earlier message of the same conversation ("Assignment outside running root").
- **Team chat shows times:** each message and reply carries its time, a working team shows how long it has been at it, and each asked member shows since when it has been running, how long it took, or that it is waiting for its earlier task.
- **The Chief no longer stops after handing work to a member:** a turn that only delegated, without a written reply, was recorded as failed ("stopped without a result"), so the Chief never came back with the members' results. It now waits for them and answers.
- **Stopped requests no longer offer Stop:** a request that already ended shows Dismiss, and one waiting for you shows Cancel. Stop appears only while something is running or queued.
- **The team no longer asks which conversation a message is for:** a message typed in a team's chat is filed into the conversation the decision model picks, or a new one, however sure it is. Without an answer from the model it continues the most recent conversation.
- **Team chats know what the team remembers:** a request typed in the app now carries the team's memory and the instruction to save durable facts, which only Telegram requests did, so a new conversation no longer starts blank.
- **Team screens show that they are loading:** the chat, Members & Work, Memory, Channels & Settings and the execution and connection popups show a spinner instead of an empty screen.
- **Finding a skill:** a member's list of installed skills has a search box and scrolls within its own height.

## 2.354.29 — 2026-12-03

- **Model routing:** GLM-5.4 is now a fallback model for Pi, tried after GLM-5.3, which costs the same. No first choice changed.

## 2.354.28 — 2026-12-03

- **Answering "Which conversation is this for?" asks once:** the question stayed on screen while the filed message waited its turn behind other work, and pressing an answer again was refused with "This message is already in a conversation". The question now goes away as soon as the message is filed, and the answer buttons are off while it is being sent.

## 2.354.27 — 2026-12-02

- **Running agents no longer lock the database while the disk is busy:** every agent shell command records that it is still running, and each record held the database while the disk confirmed it. With many agents working at once the app could wait past its limit, freeze for several seconds and fail requests with "database is locked". Those records no longer wait for the disk.

## 2.354.26 — 2026-12-02

- **A team stays usable after its updates disconnect:** choosing another member, saving roles and saving team settings failed, because the page forgot the team it was still showing.

## 2.354.25 — 2026-12-02

- **A busy machine no longer reports a dropped stop request as broken:** when the app froze between connecting to its background process and sending a request, the late send failed with "write EPIPE". It was still an error report when it broke before the request's own time limit, such as 14 of 15 seconds for stopping a task. It is now logged as a warning once the connection has been silent for 5 seconds, when that process drops it. A refused connection, or one broken sooner, is still reported.

## 2.354.24 — 2026-12-02

- **A team member's connections can sign in again:** starting a browser login there, or opening a saved one, failed with "Can't find variable: teamId" after the browser had already started, so the sign-in window never appeared.

## 2.354.23 — 2026-12-02

- **A login name already used in a team is a warning:** signing a member in under a name another login of the team has failed as a server error and sent an error report. It now says to choose another name or attach the saved login.
- **A busy machine no longer reports its worktree clean-up as broken:** when the app was frozen and the relay or proxy answered "HTTP 502" in its place, the background check for finished worktrees, and other housekeeping requests, showed an error and sent an error report. Such a request now counts as a dropped connection.

## 2.354.22 — 2026-12-02

- **Team execution details still open after updates disconnect.** The buttons keep the team they were drawn for instead of relying on disconnected live state.
- **Reading saved preferences no longer needs SQLite's writer lock.** The control center board no longer fails when this lookup runs while another process is writing.

## 2.354.21 — 2026-12-02

- **A busy machine no longer reports its task probe as broken:** when the app froze between connecting to its background process and asking it for its status, that process dropped the silent connection and the late question failed with "write EPIPE" as an error report. Like the same probe timing out, it is now logged as a warning. A refused connection, or one broken in time, is still reported.

## 2.354.20 — 2026-12-02

- **A team member's saved login opens again:** when the hourly clean-up had deleted a member's own conversation, "Open Live Login" and signing in again under the same name failed with "Browser profile is not granted to this conversation". Opening a login that is attached to the member now gives the member's conversation access to it again.

## 2.354.19 — 2026-12-02

- **Assistants keep their keys.** The hourly clean-up no longer deletes the conversation of an assistant or a team member that has no messages yet. Deleting it also removed the keys attached to that assistant and stopped its open sign-in browsers.
- **Team sign-ins reach the member:** a member now has its saved logins from the first message of a new conversation, and "I'm signed in" closes the sign-in browser so the member can use it. Closing the popup any other way no longer counts as signed in, and signing in again under the same name reopens that login.
- **A key sent again replaces the earlier one:** a new key given through a team's access card takes the earlier card's place for the same variable names, so it is loaded automatically. The earlier key stays in Secrets.
- **Offline machines no longer block saved logins:** an agent can open a login stored on this machine while another machine of the cluster is offline.

## 2.354.18 — 2026-12-02

- **An automation can always be turned off:** turning one off was refused when its conversation was done or gone, or its agent, model or secrets were missing, so it kept running. Those are now checked only when it is turned on or changed. When turning it on is refused, the reason is a normal refusal instead of a server error.
- **Releases publish again:** a review test still expected a schedule that runs in fresh worktrees to claim its unused conversation, so 2.354.17 was not published. Its fixes ship in this release.

## 2.354.17 — 2026-12-02

- **A message can be only an image or a file:** sending an attachment with no text was refused with "Prompt cannot be empty", and the composer had already cleared the attachment. The message is now sent. While it waits in the queue, its model can be changed without adding text.
- **Scheduled automations with a worktree ignore an unused conversation choice:** a schedule that runs each time in its own worktree no longer fails because of a conversation target it does not use.

## 2.354.16 — 2026-12-02

- **Taking over a conversation works after a relay reconnects:** when background sync was what noticed that a relay connection had dropped, the new connection was treated as background work, and so was every request that arrived over it. Taking ownership of a conversation then failed with "Cluster peer is unreachable" as soon as any other machine of the project was switched off. Requests over a reopened relay connection are ordinary requests again.

## 2.354.15 — 2026-12-02

- **Changing the model while the agent works is a warning:** picking a model, reasoning level or tools during a running turn, or while its background tasks still run after the answer, was refused with "Cannot change settings while Claude is working" as an error and sent an error report. The refusal is now a warning that says what to wait for, and nothing is reported.

## 2.354.14 — 2026-12-02

- **Releases publish again:** a new advisory on `minimatch` (used by Pi) failed the dependency audit that gates every release, so 2.354.13 was not published. Its fixes ship in this release. `minimatch` is now pinned to the patched version.

## 2.354.13 — 2026-12-02

- **Phone Inbox:** each group (Needs you, Running, To review…) folds away with a tap on its heading, and an Automations tab opens the automations. When filters hide conversations that need you, run or wait for review, a note says how many and "Show all" clears every filter; the Filter button now counts hidden automations too.
- **Bob on the phone:** background notices are messages from Bob in the one timeline, with their buttons, instead of a drawer that left half the screen empty.
- **Teams on the phone:** the Teams tab has its own title, one team picker, quiet tabs, proper buttons and a composer like Bob's.
- **Mark reviewed beside Mark done:** in the Inbox row menu, the conversation menu, the phone conversation sheet and the desktop header the two share one row. Mark reviewed is always shown and greyed out when nothing waits for review. A row's menu on the phone is a scrolling sheet and no longer runs off the screen.

## 2.354.12 — 2026-12-01

- **The phone's agents sheet opens again when something needs you:** on a phone, tapping a chip in Bob's chat failed with "Cannot read properties of null (reading 'reason')" and sent an error report whenever a conversation was under Needs you because Bob's check found it waits for you, or because a queued message waits to start. The sheet assumed only a stopped auto respond puts a conversation there. Its row now says why it waits the same way the home page does.

## 2.354.11 — 2026-12-01

- **Removing a worktree no longer rescans every worktree:** deleting a large worktree sent file sync more change events than it follows one by one, so it walked the project's whole worktrees folder twice. The app now tells file sync before it removes the folder, and only that folder is checked.

## 2.354.10 — 2026-12-01

- **Shorter freezes during background upkeep:** the periodic cleanup of synced history now works in smaller steps, large transcripts are read for usage totals a piece at a time, and several records that can be rebuilt are no longer saved by waiting for the disk each time.

## 2.354.9 — 2026-12-01

- **No error when a conversation's machine is away:** the conversation details panel reads the project's AGENTS.md from the machine the conversation runs on. When that machine was off or unreachable, the read answered "The conversation's machine did not answer; try again when it is back", which showed an error and sent an error report each time the conversation opened. The panel now just says it could not read all instructions, as it already did for a removed worktree.

## 2.354.8 — 2026-12-01

- **A Guardian block is a warning, not an error report:** when Guardian stopped a message or an action (a rule matched, or no Jev or Laya was available to check it), the page showed it as an error and sent an error report. It is now shown as a warning with the same text and sends no report. Guardian still blocks exactly as before.

## 2.354.7 — 2026-12-01

- **Shorter freezes when other machines send changes:** received changes were saved one at a time, each waiting for the disk while the app answered nothing, so a batch of 100 could freeze it for over a second. A batch is now saved in one step.
- **A freeze is reported:** when the app stops responding for 5 seconds or more, it now reports that as a backend error, to the error webhook and ntfy topic set up for errors.

## 2.354.6 — 2026-12-01

- **No error for a deleted project’s recent conversations:** opening Recent conversations or the conversation switcher asks each listed project for its conversations, to show fresh times and status. A recent conversation whose project was deleted made that request fail with "Project not found", which showed an error and sent an error report each time. The row now just keeps its stored time and shows no status.

## 2.354.5 — 2026-12-01

- **A taken worktree name no longer shows an error when a conversation starts:** a new conversation's worktree is named after it and numbered from the page's list of worktrees. When that list missed one with the same name, the page already picked the next free number, but it still showed and reported "A worktree with this name already exists". The retry is now silent.

## 2.354.4 — 2026-12-01

- **Recent conversations from a project that left this machine:** opening one from the recents list or the conversation switcher switched the page to the missing project, and from then on every refresh showed and reported "Project not found". The page now stays where it was and says the project is not available on this machine; the entry stays in recents for machines that still have it.

## 2.354.3 — 2026-12-01

- **Tasks stay quiet for a project that left this machine:** when the open conversation's project was deleted or no longer shared, the Tasks panel's check every few seconds answered "Conversation not found" and each one showed an error and sent an error report. The panel now just says the tasks are unavailable.
- **Webhook runs clean up their worktree after the chat has started:** a webhook that timed out while its chat connection was still setting up could remove the worktree under it and leave a draft pointing at a half-deleted folder. Cleanup now waits for the chat setup to finish or be cancelled.

## 2.354.2 — 2026-12-01

- **Bob's scheduled reports wake once:** the timer behind a scheduled report could fire a moment before the report was due, find nothing to run and wake again. It now runs the report on that first wake.

## 2.354.1 — 2026-12-01

- **New and ⋯ work in every layout:** in the top bar, command bar, bottom dock and tree layouts, clicking New or the ⋯ button did nothing, because the menus they open were hidden along with the rest of the left column. Both menus now open under their buttons as they do in the classic layout.

## 2.354.0 — 2026-12-01

- **Spread a machine over two disks:** Settings > Projects has two new folders for this machine. The worktrees folder says where its worktrees are kept; the temporary files folder says where agents and their commands put scratch files, and agents are told to use it instead of /tmp. Both are empty by default, which keeps today's behaviour.

## 2.353.14 — 2026-12-01

- **Show automations covers webhooks:** conversations started by a webhook stayed in a project's list whatever the checkbox said, because only scheduled tasks obeyed it. They now stay out until "Show automations" (was "Show scheduled") is on, the scheduled chip counts them, and a busy webhook no longer pushes ordinary conversations out of the list. Assistant chats stay visible; ones created before this version are filed with automations until their webhook is saved again.
- **Sub-agent runs follow their conversation:** when the conversation that started a sub-agent was hidden (marked done, or an automation run), each sub-agent run appeared as a conversation of its own with a `[Claude]` title. They now leave the list together with it.

## 2.353.13 — 2026-12-01

- **Browser sign-in card reads properly in a narrow panel:** the site address was squeezed into a column one letter wide and ran down the card. The title, address, session details and help now stack beside the Done button.
- **Offline machine notice in the Browser panel:** it now says which machine is offline and that the browsers and accounts stored on it are not listed, instead of repeating an internal reason ending in a double period.

## 2.353.12 — 2026-12-01

- **Agents keep checkouts current:** the worktree instructions agents receive now tell them to compare the project folder and each worktree with upstream before judging what is uncommitted, to bring a stale one current with reconcile-main, and to back up before any reset that discards files.

## 2.353.11 — 2026-11-30

- **Cluster history cleanup finishes on a busy machine:** the cleanup that trims old usage and queued-message history stopped with "database is locked" as soon as another part of the app wrote at the same moment, so a large backlog was never cleared. It now waits its turn and carries on.

## 2.353.10 — 2026-11-30

- **Teams on the phone:** New now offers Team, and a Teams tab opens or switches between your teams.
- **Worktrees of a project that is not a Git repository:** an agent's `merge` or `pr` there failed with a raw git error and sent an error report. It is now refused with a clear message that points to Merge to project in the app.

## 2.353.9 — 2026-11-30

- **Picking a model from another machine:** choosing a model or reasoning level in a conversation another machine runs could fail with "No API key for …" even though the model was offered, because the pick was checked against that machine's own sign-ins instead of yours. It now uses your subscriptions, as the model list and every turn do. A model your connections don't offer now shows a warning instead of an error report.

## 2.353.8 — 2026-11-30

- **File sync:** a large delete still lets the machine answer others while it is recorded, and no longer brings deleted folders back, renames a file that replaced a folder to a conflict copy, or leaves removed files in the index after an interrupted first scan.

## 2.353.7 — 2026-11-30

- **Deleting a conversation another machine runs:** when that machine was too busy to answer in time but had already deleted the conversation, the delete showed "Conversation owner is unavailable; delete was not confirmed". It now counts as done once the other machine's record of the delete has arrived.

## 2.353.6 — 2026-11-30

- **Worktree merges no longer freeze a busy machine:** checking or merging a worktree with many changed files started one git process per file, and on a machine with a large server each start paused everything for a moment. The files are now stored with a single git process.

## 2.353.5 — 2026-11-30

- **Lighter cluster history:** a machine that shares projects keeps less old bookkeeping, which was slowing busy machines. Usage and difficulty records sent to other machines are now kept for 5 days instead of 14 (each machine still keeps all of its own), and the text of a queued message is dropped from that history a day after the message was sent or removed. A machine that was away for more than 5 days no longer receives its peers' older usage.

## 2.353.4 — 2026-11-30

- **Layout menus:** in the new layouts' menus, Dashboard now has its own icon and is back in the top bar's Dashboards menu, and teams are listed under their own Teams heading, with Settings and the theme at the bottom. The search names a team as a team.

## 2.353.3 — 2026-11-30

- **File sync:** deleting a very large folder, such as a removed worktree with over 100,000 files, no longer stops file sync from answering other machines while it records the deletions. Before this, their requests waited more than 60 seconds and failed.

## 2.353.2 — 2026-11-30

- **File sync:** when a machine's file sync is too busy to answer another machine within 60 seconds, it now answers that it is busy, and the other machine tries again later, instead of failing with an error and sending an error report.

## 2.353.1 — 2026-11-30

- Deleting a queued message just as it starts is refused with a warning, "Queued prompt is already starting; use Stop to end its turn", instead of an error and an error report.

## 2.353.0 — 2026-11-30

- **Choose your layout:** on a wide window the app now offers five arrangements: a top bar, a command bar, a bottom dock, a project tree, and the classic left column. It asks the first time it opens, and you can change it in Settings → Appearance. The phone is unchanged.
- **Command search:** Cmd+K (Ctrl+K on Windows and Linux) opens the search, which now finds pages, actions such as New project or Mark done, and teams by typing, as well as projects and conversations.

## 2.352.3 — 2026-11-30

- In a conversation several people share, changing, moving or deleting a queued message another person wrote is refused with a warning, "Only the prompt's author may change it", instead of an error and an error report.

## 2.352.2 — 2026-11-30

- **Learning:** see and edit cluster and project lessons in Settings, ask an agent for explanations or changes, and inspect routing decisions. Each node can opt in to contributing while still applying shared lessons when contribution is off.

## 2.352.1 — 2026-11-30

- **Files on another machine:** opening a file, image or attachment held by a machine that is away or too busy to answer within 30 seconds now says the machine did not answer, try again when it is back, instead of failing with an error and sending an error report.

## 2.352.0 — 2026-11-30

- **Several conversations per team:** messages typed in the app now belong to conversations that keep their history. Before this every message started a fresh one, so the coordinator did not remember what you had just said. Pick a conversation in the side panel to reply in it; otherwise the decision model files the message, and the chat asks you which conversation it is for when the model is unsure or unavailable.
- **Team message queue:** each member answers one message at a time, oldest first. Waiting messages are no longer marked as running, so an update no longer leaves them stopped, and you can type the next message while one is still sending.
- **Automatic retry:** when a model provider is too busy to answer, the chat says why and tries again after 30 seconds, 2 minutes and 5 minutes. It only does so when the turn did nothing. Other failures now show the provider's message instead of only "stopped without a result".

## 2.351.0 — 2026-11-30

- **Twins' automations:** when an automation was changed on both twins while they were apart, the Automations list now asks which change to keep, with **Keep my change** and **Keep the one on** the other machine, instead of keeping the newer one on its own.

## 2.350.1 — 2026-11-30

- **Conversation details:** when a conversation's worktree is removed while it is open, such as at the end of a run that cleans up after itself, the panel now just says it could not read the project's instructions, instead of also showing an error and sending an error report.

## 2.350.0 — 2026-11-30

- **Twins' automations:** a machine now lists its twin's automations even while the twin is away, showing what the twin last reported. You can pause, change or delete them there: the change waits and reaches the twin when it is back. Each automation still runs only on the machine that owns it. If it was changed on that machine in the meantime, the newer change is kept and the list says yours was not applied.

## 2.349.5 — 2026-11-30

- **Relays out of reach:** a relay that keeps failing to connect, such as one behind a VPN that is not connected, is now tried at most every 15 minutes instead of about every two. It is tried at once when the machine wakes or joins a network, so it connects as soon as the VPN is up.

## 2.349.4 — 2026-11-30

- **Take back here:** the read-only notice that offers to take a conversation back now looks like the other takeover notices, with the same amber strip and button.

## 2.349.3 — 2026-11-30

- **Take over here:** the button offered when a conversation's machine does not answer now looks like the other ownership buttons, instead of a plain grey browser button that wrapped onto two lines. The strip around it is laid out the same way whatever message it shows.

## 2.349.2 — 2026-11-30

- **Browser sign-in:** when the connection drops while the app checks for a browser sign-in waiting in another conversation, it now shows only the usual "No connection to Joint Bob" notice, instead of also showing an error and sending an error report.

## 2.349.1 — 2026-11-29

- **Assistant Teams:** Deleting a team that still has work in progress, or is still connected to Telegram, now shows a warning that names what to do first, instead of an error and an error report. A new team's Chief is busy with its first setup message for a few seconds, so Delete right after **+ New team** hit this.

## 2.349.0 — 2026-11-29

- **Team chat redesigned:** a team's page is now a normal chat, oldest first, with the reply box under it. The suggested team and each sign-in or key request appear as cards in the chat, one request at a time, and a side panel shows the team's name, members and what is still not connected (one line on a phone). A sent message shows at once, and Enter sends it.
- **Team setup interview:** messages typed in the app now carry the coordinator's setup and connection instructions. Before this they reached only Telegram messages, so the interview never ran from the app.
- Fixed **Save & Grant Access** on a key request always failing, and the sidebar keeping a team's old name after it was renamed.
- **+ New team** now shows a spinner while the team is being created.

## 2.348.3 — 2026-11-29

- **Twin sync:** A transcript that was rewritten or replaced by a shorter copy while a twin was listing the project no longer fails the whole transcript list with "Transcript changed during hashing" and an error report. The file is read again and listed as it is now.

## 2.348.2 — 2026-11-29

- **Assistants:** An assistant created inside a team, which stays behind when that team is deleted, can now be deleted from the control center. Before, its Delete button failed with "Assistant not found" because the team's project was already gone.

## 2.348.1 — 2026-11-29

- **Conversations:** Pressing Compact right after Stop now compacts the conversation, instead of failing with "You stopped the turn" and sending an error report. Like sending a message, Compact ends the pause that Stop put on the queue.

## 2.348.0 — 2026-11-29

- **Assistant Teams set up by chat:** **+ New team** now creates the team with a Chief and opens Team Chat, where Chief interviews you (name, purpose, services, limits), decides the roles, says which secrets and sign-ins they need, and asks for each sign-in with an in-chat card. The approval card can name the team. The four-step setup wizard is gone; voice and Telegram stay in the team's settings.
- **Faster team design:** the catalog Chief reads now lists the secret variables each skill needs, so it no longer searches the disk for them.
- Added an Outlook (Microsoft 365) shortcut to a team member's live browser sign-in.

## 2.347.2 — 2026-11-29

- **Conversations:** Typing `/compact` while a turn is still running now shows a warning asking you to wait for the turn to finish, instead of a "Conversation is busy" error and an error report. Switching harness or restarting during a turn is refused the same way.

## 2.347.1 — 2026-11-29

- **Worktrees:** When an agent's worktree merge stops because uncommitted edits in the project folder touch the same files, the agent now gets a clear refusal that lists the files and points it to `pr --merge`, instead of a server error and an error report ("Protected uncommitted edits overlap this task"). The edits in the project folder are still left untouched.

## 2.347.0 — 2026-11-29

- **Assistant Teams in-chat access requests:** Chief and specialists can now request missing API secrets, persistent live browser logins, MCP servers, or skills inline in Team Chat via interactive approval cards. Granted access persists in Joint Bob Secrets, Browser Profiles, MCP, and Skills so it can be reviewed, edited, or revoked anytime.
- **Direct team links & mobile PWA shortcut:** Added Relay/Tailscale-friendly `/team/<id>` and `/team/<id>/settings` deep links, per-team PWA manifests for 1-tap phone Home Screen icons, and copyable links in **Channels & Settings**.
## 2.346.31 — 2026-11-29

- **Sidebar:** Clicking **Teams** or **Projects** collapses that section without hiding the sidebar, and each section remembers its state after a reload.
- **Sidebar:** The collapsed sidebar on Bob's page stays a narrow icon rail.

## 2.346.30 — 2026-11-29

- **Inbox:** Deleting a conversation that is already gone, for example one a cleanup or another machine removed first, no longer shows "Session not found" or sends an error report.

## 2.346.29 — 2026-11-29

- **Subprocess lifetime:** A process-table check that times out because the app was briefly busy or the machine was overloaded is now logged as a warning and retried a second later, instead of sending an error report ("Joint Bob subprocess lifetime check failed: Command failed: /bin/ps …"). A check cut short this way is no longer read as an empty process list, which could make the app lose track of a command's child processes.

## 2.346.28 — 2026-11-29

- **Model routing:** Planning on Antigravity now uses Gemini 4 Neon at high reasoning, falling back to Antigravity’s own default.

## 2.346.27 — 2026-11-29

- **Git AI features across machines:** Asking for an overview, story or answer about a project another machine holds now uses your own subscription there, instead of failing with "Claude is signed out".
- **Updates:** A running conversation that has no transcript to resume from yet now postpones the update with a clear message instead of failing it.
- **Queued messages:** A message already being sent to the agent now shows "Starting", with Delete, Edit and the move and merge controls disabled.

## 2.346.26 — 2026-11-29

- **Activity summary:** A conversation that opens read-only because its machine does not accept runs from this one no longer asks that machine to write its summary, and no longer shows the Write summary button. Its stored summary still shows. Before, opening the panel, each new answer under the "while this panel is open" policy, or the button sent a request the machine refused, which showed an error ("This node does not accept runs from other nodes") and sent an error report.

## 2.346.25 — 2026-11-29

- **Bob auto:** A request to read a cost, usage or status figure and send a notice only if it crosses a limit is now treated as operating work (level 2), not building (level 6), so it runs on the lighter model for that level.

## 2.346.24 — 2026-11-28

- **Files:** Opening a file link in a conversation whose file no longer exists, for example one deleted since or kept in a worktree that was removed after its run, now says "File not found" in the file dialog and sends no error report. Before, it also showed an error toast ("Could not complete GET …/file-resolution: File not found") and reported it as an app error.

## 2.346.23 — 2026-11-28

- **Deleting conversations:** Deleting a conversation while its turn is running now shows a warning that it was not deleted, and sends no error report. The conversation stays in the list and its turn keeps running. Before, it showed two errors and reported both. Other delete failures are shown and reported as before.

## 2.346.22 — 2026-11-28

- **Reviews:** Marking a conversation done in a project with many conversations no longer fails with "Could not complete PUT …/sessions/reviewed: Conversation not found". The review mark used to look the conversation up only among the first 50 the project lists, and a conversation marked done moves below every open one. It now finds the conversation wherever it sits in the list. Bob's side chat and conversation digests look conversations up the same way and get the same fix.

## 2.346.21 — 2026-11-28

- **Queued messages:** When Edit or Delete on a queued message is refused because the message already changed, for example after a second tap on a slow phone connection or after it started, the page now shows the message as it is now and says "Queued message changed. Its status has been updated; try again if it is still queued." Before, it said "Queued prompt changed; refresh and try again" and kept showing the old message until you reloaded the page.

## 2.346.20 — 2026-11-28

- **Chat on phones:** A long email address under your message no longer sticks out of the message bubble. The time and ticks now move to a second line when they do not fit beside it.

## 2.346.19 — 2026-11-28

- **Connection:** When the connection drops while a page is still downloading an answer, as on a phone switching networks, Joint Bob now shows the "No connection to Joint Bob" notice and sends no error report. Before, it showed an error such as "Could not complete GET /api/control-center/board: Failed to fetch" and reported it as an app error.

## 2.346.18 — 2026-11-28

- **Instructions:** Opening or saving a project's AGENTS.md for a conversation that runs on another machine, while that machine cannot be reached, now says "The conversation's machine did not answer; try again when it is back". Before, it failed with a server error ("fetch failed").

## 2.346.17 — 2026-11-28

- **Instructions:** Opening a project's AGENTS.md for a conversation that runs on another machine while that machine is restarting now waits and tries again, as other pages already do, instead of showing "This node is starting". Before, the machine's request to try again was dropped on the way to the page.

## 2.346.16 — 2026-11-28

- **Connection:** Background bookkeeping writes (read watermarks, recents, push-subscription refreshes, worktree cleanup, and open-timing telemetry) no longer raise or pin the "No connection to Joint Bob. Check that any recent change was saved." notice on brief network blips; they still log to **Settings → Logs** and alert on HTTP errors. WebSocket activity now clears read-only disconnect notices, and explicit write notices update their wording once reconnected.

## 2.346.15 — 2026-11-27

- **Subscription pools:** A Pi member whose provider account has run out of credit, such as z.ai's "429: Insufficient balance or no resource package", now hands the turn to the pool's next member instead of failing it. A Pi provider that rejects the member's sign-in (401 or 403) does the same. Before, the provider's status was lost on the way to the pool, so it treated these as ordinary errors and stopped.

## 2.346.14 — 2026-11-27

- **Subscription profiles:** Deleting a profile that is still in a pool now says "Remove this profile from its pools before deleting it" and keeps the profile signed in. Before, the profile was signed out first and the delete then failed with a server error.

## 2.346.13 — 2026-11-27

- **Pi provider profiles & Assistant Teams:** Bounded Pi profile model discovery to a 5-second timeout with a 60-second failure backoff so an unresponsive custom Pi provider can no longer hang `/api/team-hub`, the New Team Setup wizard, or model pickers indefinitely.
## 2.346.12 — 2026-11-27

- **Diagnostics:** The performance log now records how long each harness takes to check its installation, check its sign-in and list its models, so a slow or stuck harness list or automation editor can be traced to one harness and one step. Nothing else changes.

## 2.346.11 — 2026-11-27

- **Assistant Teams:** Clicking **+ New team with Chief…** now opens the setup wizard immediately instead of stalling 10–14s on unreachable cluster peers, shows inline loading/retry feedback if cluster data is still loading, and coalesces concurrent `/api/team-hub` requests.
## 2.346.10 — 2026-11-27

- **Conversations:** Deleting a conversation that another machine runs no longer says "Conversation owner is unavailable; delete was not confirmed" when that machine is only busy, for example just after it restarted for an update. The delete had gone through anyway; this machine now waits up to two minutes for the other machine's answer instead of 30 seconds. A machine that is switched off or cannot be reached is still reported as before.

## 2.346.9 — 2026-11-27

- **Stability:** The server no longer exits when a database write cannot get the lock another process is holding. The change is not saved and the error is logged and reported, but the server keeps running. Before, each such exit restarted the server into a slow start-up, which made the next lock wait more likely.
- **Stability:** A relay sharing heartbeat that cannot be saved is skipped until the next one instead of failing.

## 2.346.8 — 2026-11-27

- **Pi:** Starting an Auto respond check no longer waits for unrelated provider catalogs once Pi finds the requested model. The selected account still has to pass the normal sign-in check.

## 2.346.7 — 2026-11-27

- **Connection:** A page open while Joint Bob restarts for an update no longer shows errors such as "Could not complete GET /api/cluster/inventory: This node is starting" or "Could not complete GET /api/health: Service Unavailable", and no longer sends an error report for each. While a machine is starting, Joint Bob answers some reads with "not ready yet, try again shortly"; the page now retries those and then folds them into the single connection notice, as it already did for a read that gets no answer. Writes, and Joint Bob's other errors, are unchanged.

## 2.346.6 — 2026-11-27

- **Auto respond:** A failed recovery connection no longer invalidates a decision running on another connection. A responder that can't start within two minutes stops and shows why instead of leaving the chat stuck on "checking the work".

## 2.346.5 — 2026-11-27

- **Conversations:** Reopening a conversation that was just deleted, on this machine or another, now shows "Conversation not found", and the list drops it. Before, while its transcript file was still on disk, the page showed "Conversation record was deleted" and sent an error report on every reconnect.

## 2.346.4 — 2026-11-27

- **Assistant Teams:** When the team open in the control center no longer exists, for example because it was deleted in another tab or on another machine, the page now says so once, inline, and stops asking for it. You stay on the same screen. Before, it kept asking every four seconds, showing an error and sending an error report each time. For a team on another machine, it is called gone only once that machine's cluster can be reached, because a host that is away can also answer "not found".

## 2.346.3 — 2026-11-27

- **Connection:** When an update restart briefly takes Joint Bob offline and the page reaches it through the relay or a reverse proxy, a read that the proxy answers with 502 or 503 is now retried and then folded into the single connection notice, as a read that gets no answer already was. Before, each one showed an error such as "Could not complete GET /api/harnesses: HTTP 502" and sent an error report. Errors that Joint Bob itself returns, and writes, are unchanged.

## 2.346.2 — 2026-11-27

- **Performance (Linux):** A new file in a conversation transcript folder no longer makes the server read that folder's whole listing again. On a machine with thousands of transcripts in one folder this took over a tenth of the server's processor while agents were running; creating 300 files in a folder of 6,600 went from 2.5 seconds of processor time to 11 milliseconds.
- **Performance:** Conversation lists no longer work out every conversation's transcript location on each listing just to confirm it is inside the server's own account.

## 2.346.1 — 2026-11-27

- **Assistant Teams Live Browser Login:** Fixed the browser  command payload (uid=1000(ilia) gid=1000(ilia) groups=1000(ilia),4(adm),24(cdrom),27(sudo),30(dip),46(plugdev),101(lxd),988(docker) instead of ) so the release build compiles cleanly and opens inline browser logins in interactive control mode.
## 2.346.0 — 2026-11-27

- **Assistant Teams setup wizard:** Step 2 now shows a live activity card with elapsed timer, live tool-call trace steps, and an Inspect live button; renders Chief replies and Team Activity answers as formatted Markdown; orders messages chronologically with auto-scroll; and fixes checkbox wrapping and nested scroll clipping.
- **Service connections & Live Browser Login:** Opening Connect services is now instant (skips full harness/model probes), guides you through Skill + API Secret, MCP Server, or Web / Live Browser Login, and opens an inline interactive browser viewer directly in the modal.
## 2.345.11 — 2026-11-27

- **Auto respond:** The timeout now includes setup and cleanup. Stop and new messages no longer wait for a stalled responder to finish.
- **Queued messages:** After a restart interrupts a message's start, the conversation shows "Start uncertain" and warns before a retry. Reopening the conversation no longer reports the same queue error again.

## 2.345.10 — 2026-11-27

- **Chat:** A queued message that an update restart caught while it was starting can now be edited or force started. Before, Edit and Force start were refused with "Queued prompt changed" or "Queued message changed", Delete was the only way out, and every message queued after it kept waiting while the chat repeated "Queued prompt start is uncertain; edit or cancel it before retrying".

## 2.345.9 — 2026-11-27

- **Schedules:** The scheduler's check every ten seconds no longer locks the node database for schedules that are not due. Before, while another process held that lock, each check stalled Joint Bob for up to five seconds and sent a "Scheduled dispatch failed: database is locked" error report, even when no schedule was due. Schedules that are due run as before.

## 2.345.8 — 2026-11-27

- **Assistant Teams:** Deleting a team now closes its page. Before, the page stayed on the deleted team, kept checking it every few seconds (each check failing with an error) and still offered Delete team.

## 2.345.7 — 2026-11-27

- **Conversations:** Deleting a conversation that another machine runs, while that machine is not answering, now fails with "Conversation owner is unavailable; delete was not confirmed" instead of "fetch failed", and no longer sends an error report.
- **Error reports:** A background-task supervisor check that timed out only because Joint Bob itself was busy (for example just after a restart) is logged as a warning instead of being sent as an error report. A supervisor that refuses or drops the connection is still reported.

## 2.345.6 — 2026-11-27

- **Performance:** Opening a conversation that is not in its project's list (for example one whose transcript is on another machine) no longer searches every transcript folder once per open. Opens arriving together share one search, and its result serves the opens of the next five seconds. On a busy machine each search took from 18 seconds to over two minutes, and pages retrying made it worse.

## 2.345.5 — 2026-11-27

- **Performance:** A machine catching up on a cluster's changes no longer makes the machine it asks read and sort that cluster's whole change log for every page of 100 changes. On a machine holding a large log this took about a fifth of its processor and slowed everything else, including opening conversations.

## 2.345.4 — 2026-11-27

- **Assistant Teams:** A team member's Connect services window opens its Secrets & API tab again. Whenever the host had a secret that could be attached, the tab failed with "undefined is not an object (evaluating 'secret.variableNames.join')" and sent an error report. It now lists each secret's variable names.
- **MCP servers:** Adding an MCP server now names every agent that can use a shared connection, including Google Antigravity, instead of "all three agents". The setup guide says the same.

## 2.345.3 — 2026-11-27

- **Assistant Teams:** Team pages now show their confirmations again. Approving a blueprint, choosing a voice-brief provider, saving team settings, saving or deleting a memory topic, reverting a change, deleting a team, and updating a member’s secrets, browser profiles, MCP access or skills each saved the change, then failed with "toast.info is not a function" instead of confirming it, and sent an error report. An approved blueprint also did not refresh its view.

## 2.345.2 — 2026-11-27

- **Background tasks:** A turn no longer fails with "Pi credential refresh failed … cannot rollback - no transaction is active" when the task supervisor happens to be writing as an agent's background-task access is renewed. Joint Bob now waits briefly for that write to finish, as it already does everywhere else it opens the task database. A lock that lasts too long is reported as "database is locked" instead of the rollback error.

## 2.345.1 — 2026-11-27

- **Conversation feedback:** A conversation marked Done no longer shows "learning failed" when the feedback model proposes a lesson longer than the 320-character limit. Each proposed lesson is now checked on its own: one that breaks a limit is skipped and never learned, and the other lessons are still reviewed.

## 2.345.0 — 2026-11-27

- **Assistant Teams:** Replaced the cluster cards in the New Team Setup wizard with a searchable cluster dropdown that lists all joined clusters, clearly marks clusters that already have a team or are unreachable, and offers a one-click shortcut to continue setting up an existing local team.
## 2.344.12 — 2026-11-27

- **Worktrees:** Merging a worktree into a local project no longer stops with "Installed files differ from the verified candidate" when the task adds a file. The check after installing went through the project's Git index, which has no entry yet for a new file, so it read every added file as missing. The merge then stopped halfway and left the project's Git index locked.

## 2.344.11 — 2026-11-27

- **Performance:** Opening a conversation list no longer rewrites its project's "last used" time on every request. Each rewrite re-sent the project's details to every other machine and discarded the server's cached lookups. The project already first in the list is left alone, and another moves up at most once a minute.
- **Performance:** A changed Claude transcript is matched against a project's folders once per project instead of resolving every folder again for each file change, which was slow for a project with many worktrees.
- **Performance:** The usage catalog no longer queries the database for every conversation on each import when nothing about it changed. A manual usage refresh still rewrites every entry.

## 2.344.10 — 2026-11-27

- **Error reports:** A peer that loses its relay connection while downloading a conversation transcript no longer sends an error report. The download resumes on the next sync, and the server logs a warning instead.

## 2.344.9 — 2026-11-27

- **Connection drops:** A lost connection now shows a single notice instead of an error for every failed request, and sends no error report. The notice clears on reconnect, or stays until dismissed if a change may not have been saved.

## 2.344.8 — 2026-11-27

- **Connection drops:** A page load or refresh that gets no response is retried quietly for about 12 seconds before an error is shown or reported.

## 2.344.7 — 2026-11-27

- **Mobile:** Open Automations from the ⋯ menu without switching to desktop view.

## 2.344.6 — 2026-11-27

- **Model routing:** Running, shipping and release tasks on Pi now use GPT-6.1 Terra with high instead of medium thinking (4 of 17 judged turns stopped short, mostly at a failing test).

## 2.344.5 — 2026-11-27

- **Routing:** Bob auto picks a model again when its first choice cannot run. A conversation on a subscription pool gave up if the first model was unavailable, and kept whatever model it already had; it now tries the next one. For Pi, GLM 5.3 and GLM 5.3 Flash were also asked for a "medium" reasoning level they do not offer on levels 1 and 4, so they were always refused; they now use "high".

## 2.344.4 — 2026-11-26

- **Performance:** Checking whether a project's worktree folders changed costs about half as much. After 2.343.10 that check was the largest single cost left on a server with many worktrees; it now looks at the folders in one go (about 3 ms for 165 worktrees) instead of as 500 separate requests.

## 2.344.3 — 2026-11-26

- **Chat:** Brings back fixes that 2.344.0 undid by mistake. A Pi chat again lists only the models its connections offer, and a subscription pool again starts with a profile that offers the chosen model. Switching Pi models adapts the reasoning level again. A server update no longer reports "Prompt queue failed … This operation was aborted" for each turn it stops. A Guardian review requested by a background run opens that request directly again. Team agents still default to Auto mode.

## 2.344.2 — 2026-11-26

- **Performance:** The home page no longer freezes the server for up to half a minute when it reads today's spend. The total was read from every request ever saved instead of only today's (44 s for 609,000 requests on a busy server, now 31 ms). While it ran, every other page and connected machine waited and requests timed out.

## 2.344.1 — 2026-11-26

- **Files:** A file link in a conversation that runs in a worktree now opens the worktree's file. A file the agent created there and the project folder does not have yet used to answer "File not found" and send an error report, and a file both folders have opened the project folder's copy. When the worktree has been removed, links open the project folder's copy as before.

## 2.344.0 — 2026-11-26

- **Assistant Teams:** Team agents now run in Auto mode by default so Bob picks the right model for each step unless a specific model is pinned.
- **Assistant Teams:** Chiefs can now propose splitting a busy team role into multiple focused roles (with optional secret, login, and skill inheritance) alongside adding, updating, or removing members, all subject to human approval.
- **Assistant Teams:** Team members can now propose recurring schedules and webhooks that route to the Chief for review and one-step activation, visible in the team workspace.
## 2.343.10 — 2026-11-26

- **Performance:** Opening a conversation and listing conversations no longer get slower with every worktree a project has. A project's worktree folders were read one small file at a time on every listing and every open (about 870 reads in a row for a project with 165 worktrees: 17 s for one open on a busy server). They are now read side by side and kept until one of them changes (0.2 s in the same test).
- **Performance:** A busy server does less work per listing. A project's folders are worked out once instead of once per transcript, folders that do not exist are no longer tried for watching each time, queued messages are looked up only for the conversations that can have some, and the browser session list reads profile, sign-in and download details once instead of once per session.

## 2.343.9 — 2026-11-26

- **Error reports:** The browser notice "ResizeObserver loop completed with undelivered notifications" no longer shows an error alert or sends an error report. It is harmless, so it is kept as a warning in the client logs.

## 2.343.8 — 2026-11-26

- **Conversations:** Marking a conversation Done no longer fails with "learning failed: Unrecognized key" when the drafted lessons carry an extra field. The extra field is ignored, and the lessons are still reviewed and learned.

## 2.343.7 — 2026-11-26

- **Files:** Opening a file that lives on another machine while that machine is not answering now says so and suggests trying again, instead of failing with "fetch failed" and sending an error report.

## 2.343.6 — 2026-11-26

- **Error reports:** A turn that an update stops, or a queued message held back while an update is being prepared, no longer sends a backend error report. The interrupted work still resumes after the restart.

## 2.343.5 — 2026-11-26

- **Error reports:** A background task supervisor answer that arrives late because the server itself was busy no longer sends a backend error report. It stays in the local log as a warning; failed supervisor requests are still reported.

## 2.343.4 — 2026-11-26

- **Worktrees:** When local main cannot take a worktree's changes, merge now answers with a conflict telling the agent to finish with a pull request, instead of a server error that sent an error report.

## 2.343.3 — 2026-11-26

- **Pi:** A subscription pool tries a profile that offers the selected model before moving to a different model.

## 2.343.2 — 2026-11-26

- **Housekeeping:** Removed every remaining mention of the old sync tool from the repository's tests, ignore file and documents. Nothing changes for users.

## 2.343.1 — 2026-11-26

- **Model picker:** Search by model name, ID, or provider. Pi lists only models available through the conversation's sign-in or assigned pool.

## 2.343.0 — 2026-11-26

- **Learning:** Every conversation marked done is learned from again, with no approval step. Good and Bad ratings guide the review. "Not important" now means Bob decides whether the conversation went well or badly, and still learns from it.
- **Learning:** Lessons are installed straight away instead of waiting in Rule suggestions. Project lessons go to the project's `.agents/knowledge/`. General lessons go to Joint Bob's `general-knowledge/` folder, ship with the next release, and reach every agent in every project. Each rule names the conversation it came from, so it can be reviewed and removed.
- **Learning:** Reviews interrupted by a restart, or failed, are retried every hour by the machine that ran them, and never run on two machines.
- **Learning:** The Activity panel's Rules section lists every learned rule, project and general, with its evidence and a Remove button. A removed rule is not learned again.
- **Learning:** Closing many conversations at once queues their reviews one at a time.

## 2.342.0 — 2026-11-26

- **File sync:** Removed the last of the old sync tool's code, and the cleanup that took it off each machine. The built-in ignore rules no longer name its bookkeeping files, so machines on 2.341.1 or older stop exchanging files with this release until they update. A machine that skipped 2.341.0 keeps whatever the old sync tool setup it had; delete it by hand.
- **File sync:** The built-in ignore rules changed, so machines on 2.341.1 or older stop exchanging files with this release until they update, which they do on their own. Update every machine of a cluster together.

## 2.341.1 — 2026-11-26

- **Google Antigravity:** Fixed requests disappearing when project instructions were too large. Joint Bob now supplies the full instructions separately and tells you if the request itself is too long.

## 2.341.0 — 2026-11-26

- **File sync:** Joint Bob now removes what earlier releases set up for the old sync tool, once per machine and by itself: its service, the copy it downloaded, the machines it added, the saved connection, and its marker and ignore files in project folders. The text of the deleted ignore files is kept in `removed-sync-ignore-files.txt` in the data folder.
- **File sync:** A the old sync tool you installed yourself, your own folders in it, and the files in every folder are left alone. A service Joint Bob installed that still syncs a folder of yours keeps running, and the log says so.
- **File sync:** Removed the last of the choice between the old sync tool and built-in sync per project: the engine records, the phases of moving a project between the two, the relay's the old sync tool channel and the old `old-sync` settings field. Machines on 2.259.0 or later keep syncing with this release. A machine on an older release syncs its projects again once it updates.

## 2.340.15 — 2026-11-26

- **Model routing:** The classifier now treats a follow-up saying a problem is still there, or asking why something fails or is missing, as troubleshooting even when it is short, and treats approving a plan already written as carrying it out rather than planning again.

## 2.340.14 — 2026-11-26

- **Speed:** Conversation lists no longer re-read every Google Antigravity transcript on the machine each time they are built; each file is read again only after it changes. On the homeserver that was 31 MB read and parsed about 17 times a minute.
- **Speed:** Conversation lists skip the queued-prompt lookups (five database queries per conversation) for projects with nothing queued.

## 2.340.13 — 2026-11-26

- **Model routing:** The classifier now judges the latest message in the light of the conversation, and the task categories describe everyday use (status questions, shipping work, approving a plan, troubleshooting). Short replies such as "yes" or "do both" are routed instead of falling back to the conversation's default model.

## 2.340.12 — 2026-11-25

- Pi now discovers profile-specific chat models from installed provider extensions such as Experiential Labs and lets you select and resume them in Joint Bob.

## 2.340.11 — 2026-11-25

- Guardian's Personal information rule now looks for real private details (home address, phone, ID number, date of birth, financial or medical data) and no longer fires on names, emails, usernames, hostnames or file paths alone.
- Added "Also check attached images" to Guardian settings (off by default). Off, attachment lines are ignored; on, a vision model reads each attached image and Guardian checks what it shows.
- Joint Bob's own background runs (summaries, reviews, sync fixers) are no longer checked as a person's message.

## 2.340.10 — 2026-11-25

- Added GLM-5.4 to the Pi model picker for signed-in Z.ai Coding Plan profiles.
- Included the missing card reply module in the offline app shell.

## 2.340.9 — 2026-11-24

- Added configured MCP servers to Antigravity, using the same managed sign-ins on the execution machine.
- Made Antigravity follow cluster resource restrictions in strict isolation, including approved skills and MCP servers.

## 2.340.8 — 2026-11-24

- Fixed Antigravity not receiving Joint Bob's instructions for built-in tools such as the browser, secrets, worktrees, and tasks.

## 2.340.7 — 2026-11-24

- Starting a conversation in a new worktree now survives connection blips: the creation is retried, and a retry adopts the worktree the first attempt already created instead of failing with "already exists".

## 2.340.6 — 2026-11-24

- Fixed Antigravity conversations getting stuck with "Session not found" after moving to another machine. Joint Bob keeps the conversation and uses its recent history to start a replacement session before sending the queued message.
- Removed the duplicate conversation menu button on phones.
- Showed progress while taking over a conversation from an offline machine and prevented repeat clicks during the transfer.

## 2.340.5 — 2026-11-23

- **Assistant teams:** Fixed paused (`waiting_for_human`) proposal assignments and stale pending inquiries (>30 min) silently swallowing new group messages via `openRequests()`, clarified unaddressed imperative requests in `TEAM_ATTENTION_QUESTION`, logged unexpected inbox processing errors, and hardened subject summary updates.

## 2.340.4 — 2026-11-23

- **Assistant teams:** Included team replies and pending proposals in decision history and execution evidence, auto-updated subject summaries, preserved subject continuity on follow-ups, and stopped asking Confirm/Dismiss on active back-and-forth replies right after the coordinator spoke.
- **Assistant teams:** Added `team_list_proposals` and `supersedeProposalId` on `team_propose_changes` (with explicit per-field schemas) so coordinators can see and revise pending proposals, enforced explicit `team_memory_write` for "remember ..." requests while stripping duplicate YAML frontmatter, and enforced/surfaced cross-node secret usability (`unusableSecrets` / `usableInTeamProject`).
- **Error reports & UI:** Added copy/download report actions on error alerts and fixed side-chat header wrapping so the machine chip clears Listen.

## 2.340.3 — 2026-11-23

- Fixed the machine staying busy while the control center or Inbox is open: every project's conversation lists were rebuilt each minute even when nothing had changed (about 50 rebuilds a minute on a machine with 27 projects). A list is now kept until something changes, rechecked at most every five minutes.

## 2.340.2 — 2026-11-23

- Fixed a team coordinator reviewing a direct specialist answer without seeing it when the request was long: a request over about 19,000 characters pushed the answer and the review instructions out of the review, so the coordinator answered without them. The request is now shortened in the review instead.

## 2.340.1 — 2026-11-23

- Fixed the machine slowing down while it catalogued a project's conversations, such as a newly shared one: each new conversation made it recompute the cost of every conversation in that project, about 100 a second. It now recomputes only the conversation that changed, looks the counts up through an index, and no longer re-checks every project's conversation files on each list refresh when nothing changed.

## 2.340.0 — 2026-11-23

- **Assistant teams:** Any team coordinator can now inspect the host node's attachable secrets (metadata only, never values), inspect teammates' full configs and usage, and propose bundled live changes to team assistants and roster (secrets, tools, MCP servers, skills, instructions, model/harness, logins, add/create/rename/remove) with approval in Telegram or the Web UI. Approved changes apply live immediately and automatically resume the task.
- **Assistant teams:** Team coordinators now immediately review both delegated and direct `/role` specialist work (with execution traces) before publishing, and team conversations automatically inherit an assistant's attached secrets.

## 2.339.3 — 2026-11-23

- **Model routing:** Simple coding on Claude now tries Sonnet before Haiku (Haiku stopped without verifying on 4 of 11 judged turns in the last 7 reports).

## 2.339.2 — 2026-11-23

- Fixed an open conversation asking every machine for browser sign-ins about once a second while its agent worked; it now looks again only when you switch conversations or a browser starts, and a browser that starts during a look is no longer missed.

## 2.339.1 — 2026-11-23

- Fixed the machine slowing down while a conversation runs: an open page's check every two seconds no longer rebuilds the whole conversation list when nothing changed, so opening conversations waits less.

## 2.339.0 — 2026-11-22

- Fixed pages slowing down while another machine works: its usage records no longer make every open page reload all its lists about twenty times a minute. Cost badges catch up within 30 seconds, and a conversation update refreshes the worktree list at most every 15 seconds.
- Fixed a conversation that two machines both claimed: the machine running it now takes ownership, and you decide only when both are running it.
- Fixed the page header showing over a conversation opened from the Inbox.
- Fixed pinning conversations that switched agent, and added Pin and Unpin to the conversation menu and a menu button to the phone's conversation header.
- Added Open conversation to automation history, kept automation transcripts for at least 30 days, and fixed skills for automations owned by another machine.

## 2.338.2 — 2026-11-22

- 2.338.1 was not published: its release checks still expected Guardian to ask before a severe action, where it now blocks by default. Those checks now set up a rule that asks. Nothing else changed.

## 2.338.1 — 2026-11-22

- 2.338.0 was not published: its release checks failed on tests that predated private conversations. Those tests now expect the new privacy checks, and a machine again sends a twin its ordinary updates before its settings changes.
- Guardian's default rules now block only actions that are very likely to cause severe damage or leak credentials. Custom rules, opt-outs and signed policies are unchanged.
- A conversation that runs on another machine keeps trying that machine while it connects, instead of offering to take it over. Taking it over is offered only when you ask.

## 2.338.0 — 2026-11-22

- Conversations whose transcript is written from outside, such as a CLI session or a copy from another machine, again show as waiting for review as soon as their turn ends. Only a turn running on the machine itself has its list refreshes spaced out to every 10 seconds.
- New conversations can be Public or Private. A private conversation's history, queued messages and attachments stay with its owner and their twin machines; project files still sync as before.
- A simpler, calmer mobile layout across Home, the Inbox filters, conversations, the remote browser, Bob, Projects and Settings.

## 2.337.8 — 2026-11-22

- Faster conversation opening while agents work. Each write of a running conversation's transcript made the machine rebuild that project's whole conversation list for every open page, about 20 times a minute for a busy project, and list building took 45% of a Mac's server. Growth of a transcript the machine has already listed now refreshes its project at most every 10 seconds. A new conversation still appears at once, and a turn's start and end still update the list immediately.
- People an automation is shared with can edit it again.

## 2.337.7 — 2026-11-22

- The server spends much less time on its own bookkeeping, which kept the homeserver's server 50–86% busy and dropped connections to conversations running there. On Node 22, every promise copied the request context of about a dozen stores: 15% of the homeserver's CPU, plus garbage collection. The server now runs on Node's context frames, which ran the same work 9 times faster. This release updates the supervisor, so machines install it as a maintenance activation.

## 2.337.6 — 2026-11-22

- Guardian now borrows an admitted relay's shared decision model when a machine has no local TypeSafe key (and keeps relay routing for relay groups before their signed policy arrives), so shared projects no longer block turns on machines without a local key.
- Guardian's command allowlist now accepts escaped backticks and dollar signs inside double-quoted strings (such as PR bodies passed to the Joint Bob worktree CLI), and Guardian review cards disappear immediately after clicking Allow once, Allow always, or Block.
- Surface pending Guardian decisions in conversations, render Antigravity file citations, and show the version under the brand name and the project in new conversation windows.

## 2.337.5 — 2026-11-21

- Guardian blocks you less. Commands in /tmp and in Joint Bob worktrees, read-only commands (ls, cat, grep, rg, find, diff…), single sed substitutions and the project's own test, typecheck, lint and build scripts no longer wait for a model check.
- A command that Guardian asked you about no longer fails with "fetch failed" after 5 minutes. The Claude hook now waits as long as the review is open, and retries for 30 seconds when Joint Bob is restarting.
- The audit log now says how long a denied review waited and whether the timeout ended it.

## 2.337.4 — 2026-11-21

- Opening a conversation is fast again. Opening one also takes control of it, and the page renews that every 20 seconds. Each take, renewal and release made the machine rebuild every project's conversation list, the same way recents did before 2.337.2: about 300 rebuilds a minute, and local conversations took 6–10 seconds to open. Taking control now only tells open pages, a renewal tells nobody, and a Guardian step no longer marks every list either.

## 2.337.3 — 2026-11-21

- Fixed sync from a machine that had just taken its twin's administrator: its waiting events were renamed to the new account in their content but not in their keys, and the twin refused every batch that held one.

## 2.337.2 — 2026-11-21

- Opening a conversation no longer makes the machine rebuild every project's conversation list. The opened conversation becomes a recent, and a recent or a pin now marks only its own project as changed. Before, every open page then rebuilt all projects on its next board read (300–540 list builds a minute on a Mac), which made the next open slow too.

## 2.337.1 — 2026-11-21

- Fixed the failing release check: the Guardian tests now delete a folder outside the project. Deleting inside the project stopped being reviewed in 2.336.0, so those tests waited for a review that never came and no release since 2.335.6 was published.

## 2.337.0 — 2026-11-21

- Six more classic palettes in Account › Appearance: Dark+, GitHub Dark, Night Owl, Palenight, SynthWave and Light+. The logo now follows the theme's colour, highlighted messages use the theme's accent instead of a yellow tint, Gruvbox and Monokai use their own signature accents, and code blocks match each palette.

## 2.336.1 — 2026-11-21

- Faster conversation opening on a busy machine: listing a project no longer re-reads every transcript folder to look for conversations whose transcript is on another machine. Contigos had 400–600 of them and Joint Bob has 124 worktree folders, so the Mac's server was busy and opening a conversation waited 10–16 s. The folder listing is now kept and read again only when a new transcript appears, or after a minute.
- Marking a conversation done, or not done, moves its row in the Inbox column and on Home at once. Before, the row waited for the next board read, which took seconds on a busy machine. If the save is refused, the row goes back.

## 2.336.0 — 2026-11-21

- A machine that becomes a twin now takes the inviting machine's administrator: the same name and password. Before, a machine set up on its own kept a second administrator account, and each twin refused everything the other one owned, subscriptions included. Sign in on that machine with the inviting machine's name and password from then on.
- One event a machine may not take no longer blocks the whole sync batch. The machine takes the rest, and the refused events wait at the sender.
- A machine with no sign-in of its own now runs on the subscription pool of a cluster or relay it belongs to, for any project. Before, this worked only for projects shared through that cluster, and other turns stopped with "authentication unavailable".

## 2.335.6 — 2026-11-20

- New: each signed-in agent can be started with no project open. It says "Any project" and the name dialog asks which one. Before, the agents were greyed out with "Choose a project first".
- Updates no longer fail on a small machine: the installer's build gets a larger memory limit. A 2 GB relay had stopped updating for this reason, so it could not hand out relay passes.

## 2.335.5 — 2026-11-20

- Fixed "Pending join conflict": a cluster join that never finished no longer blocks that cluster. A newer invitation replaces it.
- Use a link now ends with one closing message and closes its form when every step went through. It stays open only when a step failed or waits for an approval.
- A twin's administrator account is accepted when both machines' administrators use the same email. Before, each machine rejected the other's account.

## 2.335.4 — 2026-11-19

- Default shared projects to production Guardian checks. Show uncovered projects, and warn when Guardian switches between Jev and Laya.
- Distinguish unfinished work from final review, and show browser MFA prompts inside conversations.

## 2.335.3 — 2026-11-19

- Fixed the failing release check: the desktop sidebar's saved width is now listed among the display preferences kept in the browser.

## 2.335.2 — 2026-11-19

- Fixed a long machine address running past the edge of its card in Settings › Cluster: it now ends in an ellipsis.

## 2.335.1 — 2026-11-19

- Fixed a dropdown in Settings being cut off by the group below it. The open list now sits above the next group.

## 2.335.0 — 2026-11-19

- Settings › Cluster now has a dedicated **Add a twin** button for another machine of your own. There is nothing to choose: the machine becomes a twin of this machine and of its twins, and joins every cluster this machine is in, so it reaches the same things.
- **Invite a machine** is the separate button for someone else's machine: it joins the clusters you tick and becomes nobody's twin. The two replace the single Add a machine form.

## 2.334.0 — 2026-11-19

- Labels is one list you edit in place: each label is a row with its name, icon, Generate and Remove, and **Add label** starts a new one. The text box that edits the same list moved behind **Edit the labels as text…**.
- Each custom command is one line (name, prompt, Share). The prompt opens to a few lines while you type in it, and Remove is in the ⋯ menu.
- Adding a person on Users starts from **Add a person…** above the table; the one-time password still shows under it.
- Connections lists every profile, pool and exception on one scrolling page instead of pages of four, and a pool is a row that shows its profiles in order.
- Notifications shows all of a server's topics, messages and users in one list, and Automation tags and Execution history scroll instead of paging.

## 2.333.0 — 2026-11-19

- Resources, and Joined relays with each relay's phone addresses, are continuous lists that the section scrolls, like the other Settings lists.
- Connections shows each sign-in as a row (name, state, actions) instead of a card.
- Notifications folds the form that adds an ntfy server behind **Add a service**.
- Labels lists the labels with their icons first; the box that edits the same list as text comes after them.
- The Users table's last column has a name for screen readers.
- Fixed Settings tests for the new layout: relay refusals are shown after the failed call's name.

## 2.332.0 — 2026-11-19

- In Secrets, Browser and Workspaces a row shows its main action (Edit, Close there, Secrets) and keeps the rest behind a ⋯ menu. In a narrow window the main action moves into the menu too.
- File sync and Relay (machines, tokens, audit log) are one list that scrolls, drawn in chunks, instead of pages with Previous and Next. The sections scroll as a whole.
- A picker that has not received its options yet reads "Loading…" instead of looking empty.
- Motion's choices are thumb-sized on a phone, and a long folder path or address in a help line wraps instead of widening its group.

## 2.331.0 — 2026-11-19

- Redrew Settings so a section reads as one column. Rows keep their label and control together on a wide screen, every group is a card that holds its rows (in Safari the first row of a group sat above its card), and the head is compact with the scope and save state beside the title.
- Help under a setting is now shown in full. Long lines are no longer cut to one line with a ⌄ that opens the rest.
- Regrouped the Settings list into You, Workspace, AI and agents, Access, Network, This node and About. Secrets and Browser moved to Access, Activity overview to AI and agents, and File sync to Network. Workspace cleanup now has an icon like the other sections.
- Split Account in two: **Appearance** (theme, motion, text size, interface) is its own section, and conversation history, backup before deleting, context compaction, attachments and shell commands moved to **Conversations**. Sections with many groups start with a row of links to them.
- Browser profiles and Secrets are one list that scrolls, like Workspaces, instead of pages with Previous and Next.
- System AI shows harness, provider, model and thinking side by side for each background agent, so the page is a fraction as tall. The Resources filters wrap instead of being cut off.
- Shortcuts, Labels and the changelog no longer scroll inside the section, and the changelog shows bold text instead of asterisks.
- Workspace cleanup says how many workspaces it checked and lists only the ones that need a decision. The kept ones are one folded count.

## 2.330.1 — 2026-11-19

- Fixed the conversation shaking while it opens on a running turn and catches up. The line that counts a turn's steps no longer leaves the thread and returns on every tool call, which moved everything under it up and down each time.
- New messages and the scroll that follows them now land in the same frame, so the thread is no longer drawn short of the newest line and then jumped down, on open and while the agent writes.

## 2.330.0 — 2026-11-19

- Added **Add a machine** to Settings › Cluster. One link sets up another machine: it joins the relays this machine is reached on, becomes a twin of this machine and of every twin it has (for your own machine), and joins the clusters you tick. The link works once, for 15 minutes.
- **Join cluster** is now **Use a link**. It takes a link for adding the machine, a cluster invitation, a twin link or a relay token link, says what the link will do before anything happens, and lists each step with its result. A step that fails says why, and using the link again skips the steps already done.
- A machine nobody has set up yet can paste the link on its welcome screen, next to the administrator's name and password.
- A relay now gives a machine on it a one-time pass for one more machine, so the link needs no token from the relay's operator. Turn it off under Settings › Relay › Serving › Machines on this relay can bring in another machine. A relay on an older release gives no pass, and the new machine asks it for access.
- Fixed the install commands in the README, the agents guide, bootstrap.sh and install-windows.ps1: they fetched the installer from the old repository, which installed release 2.250.0.

## 2.329.1 — 2026-11-19

- Fixed the failing release check: the activity panel's saved section and tab choices are now listed among the display preferences kept in the browser.

## 2.329.0 — 2026-11-19

- Redesigned the desktop Home: a glance strip with live Activity, Automations, Clusters and Dashboards tiles, focus tabs to look at one section, and a Customize Home menu that remembers what you show. A Home button sits above Inbox.
- Edit, create, refresh and delete your dashboards from Home with the full Dashboard Editor.

## 2.328.1 — 2026-11-19

- Fixed saving settings that carry the new shortcut layout: the server refused keymap version 5, which broke syncing a person's profile to another machine.

## 2.328.0 — 2026-11-19

- Added collapsible sections to the desktop Inbox. Counts and Show all stay visible, and the browser remembers which sections you closed.
- Made Inbox section headings more compact and stopped them from overlapping conversations in narrow sidebars.
- Focused the message box when starting a new conversation, even while its worktree is still being created.

- The Quick reply window keeps its recent messages readable: the history no longer collapses to a sliver above the reply box.
- Deleting a conversation from the Inbox removes its row at once and finishes in the background, without opening the conversation. Older conversations no longer fail with "Session not found", opening one past the project's newest 50 works, and the Inbox refreshes when a cleanup, retention or another machine removes conversations.

## 2.327.2 — 2026-11-19

- Removed four stray backup files that were published with the last release. Nothing in the app changed.

## 2.327.1 — 2026-11-19

- **Hide automations** in the Inbox: a switch under the State | Project | Folder row (and in the Filter of the Show all page and the phone's Home) leaves the conversations that schedules and webhooks start out of every list: the groups, by project, by folder, Pinned, Show all and Home. The choice is kept in this browser.
- A group's heading, a project's name and a folder's name are now larger than the conversation rows under them.
- The offline shell now includes the takeback notice module, which it was missing.

## 2.327.0 — 2026-11-19

- Added **Pinned** and **Starred** tabs to Inbox **Show all**, with the same search and filters as the other tabs.

## 2.326.2 — 2026-11-19

- Fixed the Inbox column's project filter: its list was as narrow as the box beside the State | Project | Folder switch, so project names broke over several lines. It now opens 270 px wide, to the left, one line per project.

## 2.326.1 — 2026-11-19

- The Inbox's **State | Project | Folder** switch is also on the phone's Home, with 44 px controls.
- A sub-agent's conversation sits under its parent in the Inbox, with a **▾ n** tag that folds it.
- **Labels** and **Worktrees** join the filters of the Inbox's Show all page and the phone's Home.
- A project's menu in the Inbox has **Notes**, **New worktree…**, **Manage worktrees** and **Review together…**, which open them in the project.
- Pinning in the Inbox and in the project list now means the same thing: a conversation pinned in one is pinned in the other, also after the agent was switched.

## 2.326.0 — 2026-11-18

- **The Inbox now lists every conversation.** Finished scheduled runs, done conversations, read-only copies and conversations nobody has written in yet appear in it, in two new groups: **Scheduled** and **Done**. Rows show tags for their worktree, Auto respond, Read-only and New, and pinned and starred ones are marked.
- **Group the Inbox by State, Project or Folder** with the switch above its list. By project shows a section per project (pinned first) with its counts, a **+** for a new conversation in it and the project's own menu (Git, GitHub issues, Automations, Skills & tools, Budget, Edit, Lock, Secrets and the rest); its name opens every conversation of the project.
- **Folders and subfolders, as in a mailbox.** Make folders, make subfolders inside them, and file a conversation with **⋯ › Move to folder…** or by dragging it onto a folder. **Pinned**, **Starred** and **Not filed** are views across every folder. A filed conversation leaves Scheduled, Earlier and Done but never Needs you, Running or To review, so filing cannot hide anything that needs you. Deleting a folder deletes no conversation.
- Every Inbox row has a **⋯** button, and its menu now has what the project's list offered: Mark done, Rename, Fork, Move or copy to project, Budget, notifications, New automation, Secret accounts, Classification, Colour and Delete.

## 2.325.2 — 2026-11-18

- Opening a conversation no longer says "That conversation is no longer listed" while its project's list is still loading. This happened when a card was clicked twice, or clicked right after the page loaded: the chat went blank and the status stayed on "Opening…".
- When a conversation really is gone, the status now says "Not listed" instead of staying on "Opening…".

## 2.325.1 — 2026-11-18

- A turn on a cluster subscription pool now waits for the relay that holds the sign-in when it cannot be reached, instead of failing at once with "The relay holding claude cannot be reached". This happened right after a service update restarted the relay. The turn tries again after 1 second, then 2, 4 and so on up to every 30 seconds, and at once when the relay answers anything else, for up to 5 minutes. A model request in a turn that is already running is held the same way.
- The 5 minutes count from the relay's first failure, so the pool's next member on the same relay does not wait again. After that the error says how long the relay has not answered.
- **Stop** ends the wait right away.

## 2.325.0 — 2026-11-18

- A conversation now waits for review until you mark it done. Opening it to read it, the board's **Review** button, and the page reopening it after a restart or reload no longer count as a review. **Mark all reviewed** still clears a project's reviews.
- A conversation marked done no longer waits for review anywhere (its row, the review inbox, the board, review notifications), whichever Done button was used. If it runs again afterwards, its new answer waits for review again.

## 2.324.1 — 2026-11-18

- Taking a conversation over twice at the same moment no longer fails with "A transfer is already in progress for this conversation". This happened when the page moved a conversation to this machine by itself while you pressed Take ownership, or when two windows asked together. Both requests now wait for the one transfer and get the same answer.
- A transfer that several pages wait for is cancelled only when all of them have left. Before, closing or cancelling in one page undid it for the others.
- While a cancelled transfer is still being undone, a new attempt says so and asks you to try again in a moment.
- Guardian lets direct Joint Bob commands and ordinary Git and GitHub operations through without a model check, and still blocks deleting the dev, main, master and staging branches.
- An approval Guardian remembers applies only to the conversation it was given in.
- Automation turns that opted out of Guardian are no longer checked, on this machine or over the relay.
- The built-in dangerous-command question is narrower. Custom questions are kept as written.

## 2.324.0 — 2026-11-18

- Opening a conversation from Home, the Inbox or the board shows it at once, with a spinner while it loads. Before, the page stayed as it was until the conversation arrived, sometimes for several seconds.
- Conversations open without waiting for their project's list, and one that runs on another machine no longer waits up to five seconds for a check that the machine is online. If that machine turns out to be offline, the conversation still moves to this one as before.
- When the link to the machine running a conversation drops, the chat says so while it reconnects instead of repeating "Opening this conversation on…".
- Each machine records how long conversations take to open in its performance log, so the speed of opening can be measured.

## 2.323.5 — 2026-11-18

- The workspace cleanup settings now load offline: their module was missing from the list of files the app keeps for offline use, which also stopped releases from publishing.

## 2.323.4 — 2026-11-18

- An agent no longer reports the browser as blocked because another machine in the cluster is offline. The browser's profile and status listings name that machine, say that only profiles and browsers stored on it are missing, and show which machine a new browser opens on.
- A browser command without a profile reaches the conversation's running browser while an unrelated machine is offline. A machine the conversation opened a browser on must still answer first.
- Agents are told to choose a browser machine themselves only when the user asks for a specific one.

## 2.323.3 — 2026-11-18

- Updated Claude Code, the bundled Pi SDK, Express request parsing and Zod validation to patched releases. Malformed compressed requests can no longer crash the server, and oversized constrained collections are rejected before validating every item.
- Removed the obsolete package lock. Releases and security checks now use the shipped npm shrinkwrap, with weekly dependency updates and production vulnerability audits in CI.
- Kept failed Pi extension-package installations visible as unavailable after the SDK upgrade.

## 2.323.2 — 2026-11-18

- Masked saved secrets as `***` before writing service and task logs or sending error notifications, even when Guardian is off.

## 2.323.1 — 2026-11-18

- **Model routing:** Pi's automatic routing now uses GPT-6.2 Sol and GPT-6.2 Astra (released 2026-11-17) in place of GPT-6.1 Sol and GPT-6 Astra.
- Pi lists GPT-6.2 Sol and GPT-6.2 Astra before its own update knows them. Joint Bob only adds a model Pi's catalog lacks and never replaces one Pi or you defined, so once Pi lists them its own entries are used.

## 2.323.0 — 2026-11-17

- Merged scheduled tasks and webhooks into one kind, an **automation**, started either on a schedule or when its webhook is called. You can switch the trigger later; switching to a webhook makes a new address, shown once, and switching to a schedule turns the old address off.
- Automations are made and changed only in the control center's **Automations** tab, in one editor with **Setup**, **Trigger**, **Run**, **Context** and **History**. The Scheduled tasks dialog, the Webhooks tab in Settings and **More options…** are gone; the project and conversation menus, the chat toolbar and an assistant's **Automations** button open the editor.
- A scheduled automation can now have files, tools, skills, memory and secret accounts, and a webhook can choose its machine, model, worktree and auto reply and turn itself off after a failed run.
- Existing scheduled tasks and webhooks become automations when the machine starts: their schedules, next runs, histories, addresses and Telegram bots stay as they were. Every machine of a cluster needs this version to manage automations on the others.
- Fixed "null is not an object (evaluating 'preferred.modelId')" when opening a scheduled task without auto reply.
- Fixed changing a scheduled automation from Bob's chat turning a paused one back on or dropping its instructions.
- Expired Codex sign-ins now move the turn to another account instead of failing it.
- Removed the duplicate theme and Settings buttons from Bob's top bar.
- Antigravity turns in a cluster pool fall back to this machine's own Antigravity subscription, and only the thinking levels Antigravity accepts are offered.

## 2.322.1 — 2026-11-17

- **Delete team** now asks for confirmation in the app's own dialog.

## 2.322.0 — 2026-11-17

- Added **Delete team** to the shared team view, so a spare team can be removed from any machine of its cluster, with its project, workspace and conversations. A team still connected to Telegram or with work running is refused.

## 2.321.5 — 2026-11-17

- Fixed the Projects view on the desktop: the **Filter** label no longer overlaps the project search row, conversation rows and the search boxes' focus rings are no longer cut at the edges, and the project list is styled like the Inbox.
- Brought back the project dropdown in **New › Conversation…**, so a conversation can be started in any project from the dialog.

## 2.321.4 — 2026-11-17

- Sharpened the automatic model choice: a report that something does not work is no longer taken for a plain question, and making a mock, listing layout options or building a feature whose approach is chosen is no longer taken for planning, which sends work to the costliest model.

## 2.321.3 — 2026-11-17

- Brought back the Inbox entry in the left column. Choosing it from any of Bob's pages (Automations, Dashboards, Assistants and the rest) leaves that page and returns to the Inbox.

## 2.321.2 — 2026-11-16

- Choosing a place in the left column (Automations, Dashboard, Costs, Bob…) now closes a conversation that is open over Bob's page.
- The left column's list is one scroll with up to ten conversations of each group; **Show all** has the rest.
- Fixed a long worktree name running over the project, state and agent in a conversation's header.

## 2.321.1 — 2026-11-16

- Fixed the release of 2.321.0, which did not publish: the phone's greeting no longer keeps the name of the last visit in the browser.

## 2.321.0 — 2026-11-16

- Made Bob the first conversation of the left column's list, with the Joint Bob mark, instead of a place with a sub-menu. **Dashboard**, **Dashboards** and **Assistants** are places of their own, and **Memory** opens from Bob's chat.
- Added a project filter above the column's list, kept in this browser. Every group shows at least its first three conversations and the list scrolls on a short window.
- Fixed the **Show all** list squeezing its rows when there are many, and kept it to a readable width on a very wide window. The Activity panel is wider on wide windows.
- On the phone, folded Home's filters behind one **Filter** button beside **Select**, showed the system messages above them, and replaced the empty headings while loading with the shape of the list. Bob's chat hides an empty Background updates block.

## 2.320.2 — 2026-11-16

- Fixed your machines failing to sync with each other after you stepped into a conversation Bob had not checked yet. The record of that was sent incomplete, the other machine refused it, and everything sent with it was refused too. Such records are now accepted, so what was held back is delivered, and new ones are sent complete.

## 2.320.1 — 2026-11-16

- Fixed pressing **Bob** after **Projects** on Bob's page: the left column shows the Inbox again instead of keeping the project list.

## 2.320.0 — 2026-11-16

- Merged Bob's page and the Inbox into one shell. The Live agents board is gone: the Inbox in the left column lists the conversations, **Bob** opens his chat filling the page beside it, with his background updates alongside, and his other pages are a sub-menu under Bob.
- Moved what only the board had into the column: system messages as one line above the Inbox, a right-click menu on every row (Snooze, Wake, Star, Pin, Let Bob control, Terminal, Git, Folders, Story, Overview, the project's dashboard), a Snoozed list, and **Move…** in the Inbox's Select bar to send conversations to another machine.
- Costs opens as a page beside the left column, and the head names the page that is open. Bob's display agent's answers show in his chat again, with their Undo.

## 2.319.0 — 2026-11-16

- Added Bob as the first place in his sub-menu in the left column: his chat fills the page beside the column, like a conversation, instead of floating over it. Opening another view folds it back into the Ask Bob button.

## 2.318.1 — 2026-11-16

- Confirmed assistant replies from worktree-backed topics and kept command reloads inside the conversation's worktree.
- Started prompts arriving during an auto-reply check instead of leaving assistant setup waiting indefinitely.
- Fixed local voice transcription when the worker inherited a lower background CPU priority.

## 2.318.0 — 2026-11-16

- Bob's page now shares the app's shell: the left column stays beside it, so Projects, Automations, Costs and every conversation are one click away from any of Bob's pages. Bob's views (Live agents, Dashboard, Automations, Bob's memory, Dashboards, Assistants) moved from the tabs on top of the page into a sub-menu under Bob in the left column, and the column's conversation list steps aside while the Live agents board is open.

## 2.317.12 — 2026-11-16

- Routing: Planning (level 10) now needs a model score of at least 90, so Claude Opus is chosen over Sonnet there. Sonnet scores 86 at that level and no longer qualifies.

## 2.317.11 — 2026-11-16

- Removed the collapse arrow at the top of the Activity panel on the desktop. The panel icon in the conversation header opens and closes it, as before; the phone keeps its own button.

## 2.317.10 — 2026-11-16

- Applied the default worktree setting to every new conversation, including Bob, quick notes, schedules, webhooks and remote starts. Kept explicit folder choices across restarts and stopped failed copies from starting in the project folder.

## 2.317.9 — 2026-11-16

- Kept existing conversations visible in Bob's Inbox and Earlier list after switching agents, without needing another message to bring them back.

## 2.317.8 — 2026-11-16

- Team memory can belong to the whole team or to one member. A member's own notes are read only by that member, the team's playbook by everyone, so each member starts a request with just what applies to it. Members choose the scope when they record a lesson (`scope` on the memory tools), and most lessons stay with the member who learned them.

## 2.317.7 — 2026-11-16

- Team members now start every request with what the team has learned: the shared memory's playbook in full and the other topics by name. Each member is also asked to record a better method or missing source in the playbook, and the coordinator reviews how its members did the work, not only their answer, so the team gets smarter with use.


## 2.317.6 — 2026-11-16

- Completed the secret picker fix so provider names show when sharing accounts with a cluster.

## 2.317.5 — 2026-11-16

- Found secret accounts by provider when sharing with a cluster: the picker now shows "DAK-Dev · Stripe" like the Secrets page, so searching "stripe" works.
## 2.317.4 — 2026-11-16

- Team answers in Telegram are formatted: bold, code, lists and headings show as formatting instead of raw `**` and backticks. If Telegram refuses the formatting, the answer is sent as plain text.

## 2.317.3 — 2026-11-16

- When the team acts on a Telegram message, Bob now starts on it instead of replying "which subject and what work should the team handle?". That question is kept for messages the team leaves alone and for replies to a message it cannot find.

## 2.317.2 — 2026-11-16

- Showed conversation steps first and expanded, made step markers reveal tucked panels, and moved the side chat out of More into a direct btw tab.
- Kept the workspace toolbar placement in its own function so the conversation controls initialize correctly.

## 2.317.1 — 2026-11-16

- Restored app startup after the chat toolbar layout change.
- Kept Telegram assistant replies in their existing conversation instead of a temporary worktree.
- Updated twin conversations immediately after a remote turn, even when conversation metadata has not arrived yet.

## 2.317.0 — 2026-11-16

- On a wide conversation panel, the agent, model, effort and machine chips now sit on the title line beside Mark done instead of on a second line; laptop-width panels keep the two lines.

## 2.316.0 — 2026-11-16

- On Bob's page, the team context list and Bob's settings now sit in Bob's chat header instead of the top bar.
- Refresh, Theme, Settings and Exit in the top bar are icon buttons.

## 2.315.4 — 2026-11-15

- The check shown when a conversation is marked done is drawn without injected markup, which a test that guards the whole app requires.

## 2.315.3 — 2026-11-15

- On the Chat tab of Bob's page, Take control and Snooze now sit in the chat's own button row beside Mark done, and the duplicate Done button is gone.

## 2.315.2 — 2026-11-15

- The Motion setting is now kept in this browser, and the offline app includes the story voice preparation.

## 2.315.1 — 2026-11-15

- Webhooks can run with a subscription pool while preserving Guardian and worktree settings.
- Webhook headers, inbox search focus, and conversation harness icons now display correctly.

## 2.315.0 — 2026-11-15

- Existing and new webhooks and scheduled tasks now run in a fresh temporary worktree by default, with an option to opt out for each automation. Git projects fetch origin/main rather than using local or unpublished changes.
- Each isolated run starts its own conversation and removes its worktree after completion or failure. Active background work is retained, and conversation history, review settings and Guardian choices stay intact.

## 2.314.0 — 2026-11-15

- Conversation tiles now move: tiles glide to their new place, a pinned tile lifts and flies into Pinned, a new status line slides up, a starred tile pops, a conversation marked done shows a drawn check and floats a +1 to Past, a deleted one tips away, and changed counts pop.
- Every window and dialog now opens and closes with a short animation, and notifications rise in and slide away.
- A new Motion setting under Settings › Account › Appearance chooses Playful, Calm or Off; Off is the default when the device asks for reduced motion.
- The "Running" and "finished while watching" counts on the Inbox now line up on their text.

## 2.313.0 — 2026-11-15

- Guardian gained Allow always for an exact action in the same project and working directory. Changed rules still require fresh approval, and enforced relay and team protections remain in place.
- Webhooks and scheduled tasks gained a Bypass Guardian checkbox for their automated turns, without disabling checks on later manual messages.

## 2.312.3 — 2026-11-15

- Activity overview prepares narration as soon as its script is ready, reducing the wait before playback.

## 2.312.2 — 2026-11-15

- The phone's Inbox no longer flashes a project's conversation list when the page loads or a conversation opens or closes.
- Bob's toolbar buttons sit next to the project chips, and a conversation's actions and tools share one line, instead of being spread across the window.

## 2.312.1 — 2026-11-15

- The cluster agent policy page now works offline like the rest of the app.

## 2.312.0 — 2026-11-15

- The Inbox now lists every running conversation and every one to review, including those running on a teammate's machine in a shared project (marked with the machine's name, read-only), so its counts match the project badges.
- Added Source and Status filters beside the Project filter; the Show choice now limits only Earlier conversations, so Needs you, Running and To review always list all of them.

## 2.311.2 — 2026-11-15

- Larger text sizes widen the left columns so their labels are no longer cut off, and the details column is put away instead of covering the conversation when the conversation gets too narrow.

## 2.311.1 — 2026-11-15

- Settings sections now use the whole window width instead of a centred column.

## 2.311.0 — 2026-11-15

- Live agents can be sorted by Status, now the default: conversations that need you come first, then finished ones to review, then the ones still running, with each row naming its project.
- A new Select button lets you tick several conversations (shift-click for a range) and mark them done or delete them together. Deleting several shows one Undo and leaves pinned and starred conversations alone.

## 2.310.2 — 2026-11-15

- Only the coordinator listens to ordinary team messages. A greeting or request to Bob or the team is picked up from context, while a message to another agent by name ("qa, test the checkout") is left alone: those agents are reached with `/role` or `@bot`.

## 2.310.1 — 2026-11-15

- The team bot now decides from context whether a Telegram message is meant for the team. The decision model is told the coordinator, the member roles and the bot name, so "hi bob" is answered while talk between people stays silent, with no need for `@bot` or a `/role` command.

## 2.310.0 — 2026-11-15

- Bob's page shows the release number under the Bob logo, top left, so you can tell which build is running.


## 2.309.1 — 2026-11-15

- The conversation search box shows a single focus ring instead of a second one inside it.

## 2.309.0 — 2026-11-15

- The ⋯ menu above a conversation has an Add secret item, under This conversation. It opens the picker that attaches an existing secret to that conversation.

## 2.308.0 — 2026-11-15

- In the control center, the head of the panel on the right of the list now has one group at the end of its line: Review, Done and a ⋯ menu. The row of small pin, star, folder and delete icons is gone; they are labelled items in the ⋯ menu, with Delete last.

## 2.307.0 — 2026-11-15

- A cluster manager can set one policy for a cluster in Settings → Cluster → Policy & pools: block skills by name, set per-agent resource settings, and set Guardian and conversation-summary rules. Members see it read-only and cannot override it.
- A cluster can take its policy from one of its machines, such as a relay, that publishes it; the policy follows the cluster's shared projects, not the relay that happens to carry a request.
- A relay's Guardian rules reach a cluster's projects through that policy, and the production-guard warning clears when the cluster imposes the production rule.
- Joining a relay no longer blocks skills on projects that are not shared into a cluster that chose it as policy source.

## 2.306.2 — 2026-11-15

- A Telegram message from someone the team does not know yet, such as a `/bind` sent before enrolling, no longer blocks the team bot. The team answers it and drops it, so Telegram stops retrying it and later messages, including enrollment, get through.

## 2.306.1 — 2026-11-15

- Bob's floating chat window stays above a conversation that is open over Bob's page, instead of disappearing behind it.

## 2.306.0 — 2026-11-15

- The ⋯ menu above a conversation is now grouped: Open (Terminal, Browser), This conversation (Rename, Share, Scheduled tasks, Dashboard and the rest), and Delete alone at the bottom. Notify and Auto respond are no longer repeated in it.
- The right-hand column has no row of Browser, Terminal, Share and Schedule buttons and no footer any more. It is the tabs and their content, and the two switches, Answer for me and Notify me, are the first section of Activity under "When it stops".

## 2.305.9 — 2026-11-15

- On Bob's page, the theme button and the Settings button are back in the top bar, next to Exit. The bottom row that held them is gone.

## 2.305.8 — 2026-11-15

- On Bob's page, the theme button and the Settings button are back. They live in the bottom row that Bob's page had hidden; the row now stays at the bottom of the page, under the chat and the browser.

## 2.305.7 — 2026-11-15

- On Bob's page, opening the browser from a conversation's Chat tab now shows it as one panel filling the right half of the page. Before, the page was cut in half and the browser also floated as a small separate window at the far right.
- While that browser is open, the chat's side panel folds so the messages keep their width, and on screens narrower than 1800 px the conversation list folds too. Closing the browser brings both back. Bob's settings, Refresh and Exit stay in the top bar.
- In the Chat tab, the chat's side panel no longer repeats the Summary and the Steps: they are the tabs next to Chat. Its Browser, Terminal, Share and Schedule buttons stay.

## 2.305.6 — 2026-11-15

- A message on a machine whose own Claude sign-in has ended no longer shows "Command failed: …claude auth status --json". The error now names the machine that is signed out, says when its sign-in reached Claude's time limit, and tells you how to get going again: run `claude auth login` on that machine, or choose a signed-in Claude subscription profile in Settings → Profiles, then press Force start.

## 2.305.5 — 2026-11-15

- When a Claude model in a subscription pool is rate-limited, the turn now tries the pool's fallback model first, then the strongest of the other Claude models. It no longer drops to Haiku on its own: Haiku runs only when you pick it or set it as the pool's fallback, and otherwise the pool's next member takes over.

## 2.305.4 — 2026-11-15

- On Bob's page, choosing a conversation in the list no longer jumps to another one a moment later. Reading a conversation that waits for review in the Chat tab marked it reviewed, so it left the list and the first conversation that needs you opened in its place.
- The Chat tab of the list only shows a conversation: it stays To review until you open it (Open ↗ or a double click) or mark it done.

## 2.305.3 — 2026-11-15

- Picking another model for a Pi conversation in a project whose cluster requires a subscription pool works again. It failed with "Selected cluster subscription pool requires pool-aware execution". The picker now shows the new model, and your next message runs on it through the pool.
- Reopening such a conversation shows the model its next message will use, not the one its last reply ran on.

## 2.305.2 — 2026-11-15

- On Bob's page, a conversation you reviewed and did not mark done now stays in the Inbox, marked Reviewed, and the list's search finds it. Before, it was missing from the Inbox, from All and from the search.

## 2.305.1 — 2026-11-15

- A message you send while only a background task (such as a CI watcher) is still running now starts right away instead of waiting for Force start.
- The pin, star, folder and delete icons in the conversation list and preview header show again.

## 2.305.0 — 2026-11-15

- On Bob's page the Chat tab of Live agents is now the conversation's own chat: the whole history, the queued messages with Force start, Earlier, Later, Edit and Delete, and the full message box.
- Images can be pasted into a queued message while editing it; they join the message, and deleting the message removes them.

## 2.304.0 — 2026-11-14

- A team pool's Claude member whose model is rate-limited ("would exceed your account's rate limit") answers on its next Claude model before the pool moves to another member; a subscription's usage limit still hands over at once.
- An assistant team's conversations have their own folder: in the Inbox column (Team folders, each opening to every conversation of that team) and in Bob's inbox list, where they leave the Inbox scope for the team's folder. Which team a conversation belongs to is a property of its card.
- Done conversations stay out of the attention cards when the board redraws.
- The Inbox filters module ships in the offline app shell, and its date range is an allowed per-browser preference.

## 2.303.0 — 2026-11-14

- A relay's Guardian rules that use Jev are now checked through the relay: its machines send the check to the relay, which asks Jev with its own TypeSafe key, so members need no key of their own and the key never leaves the relay.
- Guardian's own Jev checks now use the TypeSafe key chosen in Settings → System AI instead of a project secret.
- A machine no longer warns that Guardian is off while a relay it uses imposes the production rule, and its team assistants may run production-capable work then.

## 2.302.0 — 2026-11-14

- Ask Bob on Bob's page is now a round icon button, with the number of things waiting on its corner.
- Under a conversation's title in Bob's list you can open its Terminal, Git, Folders and Story with one click.
- Whether a message is about an assistant team is now a property of Bob's decision (the decision model is told the teams of your clusters and their roles), instead of matching the word "team" or a role name: "have qa check the login" is recognised, "the team lunch" is not.
- What Bob promised to bring back from a team is kept on disk and survives a restart of your machine or of the team's host: the host tells your machine when a request ends, a machine that was away is told on return, and nothing polls.

## 2.301.5 — 2026-11-14

- The message box in the conversation list has a single border: focusing it no longer draws a second green one inside the box.

## 2.301.4 — 2026-11-14

- The Inbox lists every conversation: a fourth group, Earlier, holds all the conversations that are not running or waiting, from every project, on the desktop and the phone. It is read with the board at most once a minute.

## 2.301.3 — 2026-11-14

- A worktree whose pull request was merged can open another: the next pull request from it starts on a new branch, where it was refused with "already merged".

## 2.301.2 — 2026-11-14

- On the phone, the screens after the Inbox look like the desktop's inbox: conversation and project lists are rows with a serif title and one quiet line, the conversation reads as a page (your messages in a soft bubble, queued messages in one soft box with quiet buttons), and its details use the same cards as the desktop's right column.
- The phone's Inbox lists every conversation of Running and To review in one scroll, with no Show all. It showed only the first five of each.

## 2.301.1 — 2026-11-14

- The inbox, search, system messages and floating Ask Bob of 2.301.0 are released with this version: 2.301.0 was not published, because two checks of the page's source (no markup built from strings, a short list of browser-stored settings) failed on it. The inbox now draws its icons and marked words from nodes, and its width, grouping and the places of Ask Bob and Bob's window are on the list of settings the browser keeps.

## 2.301.0 — 2026-11-14

- Live agents are an inbox: a narrower list on the left and a wider panel beside it with Summary, Chat and Steps as tabs. What waits for you is part of the summary, and the tool and shell calls have their own tab. Open ↗ and + New conversation sit in one row and look different.
- Search finds conversations by words, typos and the start of a word (*makr* finds *mark*), over titles, projects, agents, folders and what was said, past conversations too. Inbox, Past, All, starred and folders narrow the list, and it groups by project or by date.
- Pin, star, put in a folder or delete a conversation from its row or the panel. Pinned and starred conversations are kept: no automatic cleanup deletes them. Delete is immediate with an Undo, and a kept conversation asks twice.
- System messages come first in the list, in colour, each saying what it means and how to fix it: Claude Code not signed in, no key for the decision model, Guardian off, a machine of yours offline. They go away by themselves once fixed and cannot be dismissed.
- Ask Bob can be dragged anywhere, and Bob's chat opens as a window that floats over the page; move it by its head and resize it by its corner.

## 2.300.1 — 2026-11-14

- Cancelling a team request with `/cancel` or Bob's Stop it now stops the turn that is running; it kept going before.
- Sending a team member work no longer fails with "no such table" on a machine that had not yet opened its team conversations.
- Asking Bob what the team is doing answers with what your cluster's members have running when none of your clusters has an assistant team, instead of "I could not work out what to change".

## 2.300.0 — 2026-11-14

- A team's conversations are named for who does what ("qa: check the sign-in page") instead of the assistant's instructions, and they show in every cluster member's project list.
- A person signed in on a team's machine with their own account sees and steers its teams, and no second team is offered for a cluster whose machines could not all be reached.
- Assistant team work runs in a cluster that has a shared subscription pool; it was refused with "requires pool-aware execution" and the group heard nothing.
- A team member that stops without a result is reported to the Telegram group instead of staying silent, with the way on: `/retry` runs it again as a new request, `/cancel` drops it.
- The team's Telegram group answers `/status`, `/cancel`, `/retry` and `/help`. Those four can no longer be role names.
- Everyone in a cluster can see its teams on any machine, send them work, read the answers, and cancel or retry a request from their own machine; the work runs on the team's host as that person.
- The team picker in Bob's control center lists the teams of all your clusters, including ones hosted on another machine, and offers a new team only for a cluster that has none. Every team has a Send work box (to a member, or to the coordinator) and its requests with their answers, Stop and Run again; this also works for a person signed in on the team's machine with their own account.
- Bob reports on the teams of your clusters, sends a member work after you press Send it, and brings the answer back to his chat, wherever the team runs.
- `/qa …` and the other role calls start even while the decision model is down; the group is told once an hour that unaddressed messages are not being read.
- A worktree merge no longer stops when the machine's local main has commits upstream lacks. Commits upstream already has, for example ones pushed from another machine, are dropped; the others are replayed on top of upstream, and the old main stays in the reflog.
- When local main still cannot take the commit, the agent lands the task through GitHub with `pr --merge`, which opens the pull request on the current main and merges it, instead of asking you how to reconcile Git.
- When the worktree commands cannot land a task either, for example because there is no GitHub token or GitHub refuses the merge, agents work it out themselves with git and gh: they commit, replay commits, move and push main, or merge the pull request. Other people's uncommitted work stays untouched, and creating branches and worktrees is still refused.

## 2.299.22 — 2026-11-14

- A Pi conversation on a subscription pool keeps its tools when one sign-in is out of quota and the next takes over. The takeover ran without the system prompt and the tools, so the agent wrote its commands as text (`bash: { "command": … }`), ran nothing, and Bob kept telling it to go on.
- When Bob tells a conversation to go on, the reason he quotes is a line of words, no longer a lone `}`.
- `[date]` in the title of a scheduled conversation is filled from the run's date and timezone.
- A running step is named once in the conversation: Thinking… and Running <tool> no longer show twice.

## 2.299.21 — 2026-11-14

- Live agents on Bob's page is a list grouped by project, with a preview of the chosen conversation: what it needs, its summary, its chat (what you asked, its last message, a box to write to it), its last steps and its actions. A List | Cards switch brings the card board back. The page also opens with Bob's chat folded into the Ask Bob button at the bottom left, and keeps it open when the control center is activated again.

## 2.299.20 — 2026-11-14

- On the phone the app opens on the Inbox, and closing a conversation returns to it unless it was opened from a project's own list.
- A conversation started in a new worktree opens at once while the project is copied in the background.
- The "what it needs" sheet reads as plain scrolling text without the attachment list, and the card outlines on the phone are no longer cut off.
- Screenshots attached in a conversation that runs in a worktree show instead of appearing broken.

## 2.299.19 — 2026-11-14

- The dashboard request box is capped at a readable width, with its buttons under it instead of stretched across the screen.

## 2.299.18 — 2026-11-14

- Answers and push instructions from the control center reach the machine that owns the conversation.

## 2.299.17 — 2026-11-13

- Automated checks match the pool host label and the start page preference, so releases can publish again.

## 2.299.16 — 2026-11-13

- Worktree merges safely reconcile already-synced main history and report blocking shared edits.

## 2.299.15 — 2026-11-13

- Conversations marked done leave the board even when background tasks remain.

## 2.299.14 — 2026-11-13

- Bob's page opens at full width with its chat folded into the Ask Bob button, now at the bottom left; asking Bob from Spotlight, a dashboard or a trigger opens the chat first.

## 2.299.13 — 2026-11-13

- Bob auto now judges a message together with the exchange it continues, so short follow-ups in a debugging thread are no longer routed as simple questions.
- Bob auto no longer sends general questions to GPT-6 Luna on Pi; they go to GPT-6.1 Terra, the cheapest model that answered them reliably.

## 2.299.12 — 2026-11-13

- New conversations focus the title first; Enter skips secret accounts and moves to Start conversation.

## 2.299.11 — 2026-11-13

- Conversation connection labels show the pool host and sharing cluster.

## 2.299.10 — 2026-11-13

- New conversations keep the starting account, so they can use its configured subscription without being opened first.

## 2.299.9 — 2026-11-13

- Interrupted conversations reopen under the account that started the turn so automatic update recovery can use its app subscription before loading the saved Pi model.

- New conversations open at step 1 with Start conversation available on every step, keeping defaults for unchanged options. Rapid reopening no longer leaves Start stuck loading. Conversation menus offer Delete conversation directly with confirmation.

## 2.299.8 — 2026-11-13

- Assistant team members have their team tools again (shared memory, delegation): opening a team conversation no longer skips switching to the assistant owner's account.

## 2.299.7 — 2026-11-13

- Copy logs in Settings → Client logs now copies even when the browser blocks its clipboard API, and says so when copying is refused.

## 2.299.6 — 2026-11-13

- On a phone the floating New button also shows over a project's conversation list and starts a conversation in that project.

## 2.299.5 — 2026-11-13

- Preserve compressed model request headers through pool proxies, fixing Codex Bad Request responses while keeping decoded response streams readable.

## 2.299.4 — 2026-11-13

- New conversations default to their own worktree. Each node enables the setting once on upgrade, and later opt-outs are preserved.

## 2.299.3 — 2026-11-13

- Fixed Claude turns failing for hours with "Profile authority busy; retry or contact the node administrator" after the process that held a profile's sign-in lock died: the lock now records its holder, and the next turn clears a lock whose holder is gone.
- On the phone, "Start conversation" no longer disappears once pressed; it stays and shows "Creating worktree…" while the worktree is made.

## 2.299.2 — 2026-11-13

- Share cluster pool assignments with every member while keeping credentials on their host.
- Restore account context when opening a pooled conversation through another node.

## 2.299.1 — 2026-11-13

- Fixed a conversation that would not open after a full disk cut a record short and the next one was written onto the same line: the damaged line is now skipped, with one warning per file, so the rest of the conversation loads.

## 2.299.0 — 2026-11-13

- Fixed a Pi conversation on an app profile starting without its cached model list, which made it re-read the catalog and report "No API key" for models it had just listed.

## 2.298.0 — 2026-11-13

- In the conversation list a "▾" after the agent icons names each agent, and offers a quick note in this project and a new project.

## 2.297.0 — 2026-11-13

- Board cards keep their main buttons in view and put Let Bob control, Story and Overview under "More ▾"; Automations says in one line which machines could not be read, with the full messages under Details; and on Bob's page background updates stay open again, so buttons like "Open dashboards" are never hidden.

## 2.296.0 — 2026-11-13

- In the conversation list the status counters show words (All, Running, Review, Done) and stay in view, while labels, clusters, Show done and Show scheduled sit behind a "Filter" button; under Statistics the tools and skills fold under one line with their count.

## 2.295.0 — 2026-11-13

- The workspace reads more easily on a computer: larger text in the project and conversation lists, the conversation and its details; the slash command chips give way to typing / in the message box, and rule suggestions read as text until you edit them. A conversation opened from Bob's page now opens beside his chat with one control line that holds Give back to Bob.

## 2.294.0 — 2026-11-12

- **Phone polish across every screen.** On Home, the Running and To review groups under the Needs you deck are reachable again (the list scrolls), tapping the words of a needs-you card opens its sheet, and the tab badge, the counts and the avatar letter have readable contrast. On Bob's page the filter chips fit without a lone chip on a third line. In a conversation the effort chip shows its name and the `/` and `@` suggestions are easier to read.
- The worktree indicator's script is part of the offline app again, so an installed app no longer misses it.
- Dialogs and panels on the phone (Terminal, Browser, Rename, Schedule, Files, Git review, Activity, Costs, Notes, Search) and the Settings sections use text of at least 13 px and controls at least 44 px tall.

## 2.293.4 — 2026-11-13

- A conversation whose agent has answered now waits under Review even while its background tasks keep running, and its status reads "Waiting for you · background tasks running" instead of "working"; the background tasks keep running and are not stopped.

## 2.293.3 — 2026-11-13

- Client logs now record every view change, whether a tap or key press caused it, and the code that made it, so an automatic exit from the control center can be traced.

## 2.293.2 — 2026-11-12

- Closing a conversation now returns to the list immediately while worktree cleanup runs in the background.

## 2.293.1 — 2026-11-12

- Fixed the browser viewer closing or appearing behind conversations opened from the control center.
- Scheduled Pi runs use app logins and skip display history to avoid startup timeouts.

## 2.293.0 — 2026-11-12

- Removed the project Kanban board: its Board buttons, task dialog, ticket conversations, ticket merges and moving tickets between machines. Conversations, worktrees, background tasks and the control center board are unchanged.

## 2.292.0 — 2026-11-12

- Bob's page is simpler: his chat beside one stage whose tabs are Live agents, Dashboard, Automations, Bob's memory, Dashboards and Assistants; the head holds the team context, what Bob watches, a "Bob is on" switch and Bob's settings; background updates fold at the top of the chat, text is larger, and the folded chat is a clear "Ask Bob" button with the number that need you.

## 2.291.1 — 2026-11-12

- Scheduled conversations show the instruction that started each run, including queued prompts.
- Messages that fail to start appear under Needs you with the reason.

## 2.291.0 — 2026-11-12

- Conversations show **Worktree: name** beside their title on desktop and phone.
- Merged worktrees expire after five days without activity; any worktree expires after ten inactive days, including unmerged changes and open pull requests.
- Expiration protects running work, open agent folders and unresolved integrations, waits for peer synchronization, and preserves conversation history.

## 2.290.1 — 2026-11-12

- A new conversation opens on the message box, focused, when its project is already chosen, and its first step names that project.
- The unpinned Model and Thinking choices in a new conversation read "Bob auto" when this machine routes prompts.
- Pressing Enter on Runs on no longer leaves its list open over the Secrets step.
- The Snooze menu on a card opens under its button in Safari instead of in the window's corner.

## 2.290.0 — 2026-11-12

- Phone: the filters on Bob's page wrap onto lines, with the project picker first, instead of scrolling sideways with the last chip cut off.

## 2.289.0 — 2026-11-12

- **Workspaces are clear section headers in the left column**: a tinted bar with a colour dot, a bold name, a count and a larger arrow, with a divider between workspaces; the bar stays at the top while its projects scroll.
- **A project or conversation with a colour tag has a soft tinted background** in that colour, not only a thin left edge; selected and hover have their own look.
- The conversation filters under the search box wrap instead of running off the edge of the column when the counts are large.
- Fixed the phone project list scrolling sideways.

## 2.288.1 — 2026-11-12

- Phone cards use accessible icon buttons so every action, including Open, stays inside the card.

## 2.288.0 — 2026-11-12

- **Needs you on the phone is a deck you can swipe.** Every card that needs you sits in one row; swipe to move on, and nothing is done to a card by looking at it or swiping past it. Tap a card to see exactly what it needs without opening the conversation: the question or request, why it was flagged, how long it has waited, your last message, the agent's last message and its last few steps. Answer, Push it on, Allow or Block, Done and Snooze are in the same place.
- **Conversations, projects and workspaces are one long list that scrolls, not pages.** No more Previous and Next. A long list is drawn in chunks as you scroll and keeps its place when it refreshes.
- **The left column is easier to read.** Workspace groups have a clear label with a line above, long team names are shortened, and a project row is one line with its path in the tooltip. The ⋯ button is always visible, in its own place beside the pin, and its menu no longer opens over the pin.
- The running mark on a conversation is a solid green dot with a pulsing ring, so it stays visible on the open, highlighted conversation.
- The narrow icon-only column has a search button.

## 2.287.1 — 2026-11-12

- The evidence-based allocation preview in Settings is built without injecting markup again, as the 2.284.1 fix had it; 2.287.0 had brought the old panel back and failed its release check.

## 2.287.0 — 2026-11-12

- Opening a conversation from the control center now puts you in control of it at once, Esc closes it even from the message box, and a new **Keep Bob out** switch keeps Bob and auto respond out after you close it, across restarts, until you turn it off or give it back to Bob. The phone sheet's **Watch** is now **Open**.
- Search (Ctrl+Option+P) now finds a conversation by its project's name followed by its title, so "marketing kangaroo" finds the kangaroo conversation in Marketing site, not only by its title.
- Bob's page is now the whole screen: the app's left column goes, the head toggles the middle between **Live conversations** and the **Dashboard**, Bob's chat sits beside it, and **What Bob looks after** stays on the right with its rows opening each view. The view you opened last opens again on every browser. Bob's chat and the right column fold into round buttons, and each lane of the board folds into its scoreboard tile.
- The live board is more fun to watch: every agent is a character that bobs while it works and waves when it needs you, running cards charge an energy bar and count their steps, a scoreboard sits on top, and a conversation that finishes cheers on its way to review. Nothing on a card is cut any more.
- Removed the **Clusters** and **Project overview** tabs from the control center.
- Worktrees keep the history that came from other machines, and work marked done that was not verified yet is kept instead of dropped.
- Model routing allocates from evidence scoped to the conversation, and a failed run recovers on the same agent a bounded number of times.

## 2.286.1 — 2026-11-12

- On a phone, a conversation's chips now include its effort level beside the model, so you can change it without opening the ⋯ sheet. It shows only for models that have effort levels and stays locked while Bob auto picks the level.

## 2.286.0 — 2026-11-12

- A cluster assistant now runs only on its cluster's subscriptions: the pool a relay assigned to the group, or the profile or pool its owner chose for that cluster in Settings › Connections. It no longer falls back to the owner's other subscriptions. Bob refuses to create one while the cluster has none for its agent, and says how to add one.
- The admins of a cluster's manager machine can now change and delete a cluster assistant and read its audit log from that machine, wherever it is hosted. A change made from there names that machine in the log.
- Those who manage a cluster assistant can remove skills from it in its Edit box.

## 2.285.0 — 2026-11-12

- Moved background updates beside Bob’s chat, with a collapsible section on mobile, so unrelated cards no longer interrupt replies.
- Added clickable conversation cards when Bob finds conversations to open.

## 2.284.3 — 2026-11-12

- The Needs you snooze menu now loads when the app is offline.

## 2.284.2 — 2026-11-12

- Snoozing a conversation under **Needs you** now carries over to your other machines; before, the snooze was dropped during sync and never reached them.

## 2.284.1 — 2026-11-12

- The evidence-based allocation preview in Settings builds its panel without injecting markup, as the rest of the app does. Nothing about how it looks or works changes.

## 2.284.0 — 2026-11-12

- Added “Let Bob control” to conversation cards, with instructions and optional iteration and time limits, both unlimited by default. Bob checks the goal is achieved, including test coverage and requested deployment, before finishing.

- Snooze a conversation under **Needs you** when you do not want to deal with it now: for an hour, until tomorrow morning, or until something changes. It moves to a **Snoozed** lane and stops counting as waiting for you, and comes back when its time comes, when the agent writes again, or when a new Guardian approval arrives. **Wake** brings it back early. While a timed snooze lasts, Bob does not send Telegram messages about it. Snoozes follow you to your other machines.

## 2.283.0 — 2026-11-12

- A conversation whose agent ends with `BOB_GOAL_BLOCKED` now goes under Needs you right away, without asking a model.
- Under the answer Bob judged, the conversation shows his check: the verdict, the reason, and how it was decided (the decision model with its confidence and threshold, or Bob's agent and its model when the decision model was unsure). When Bob passes over a turn without judging it, the conversation says why.

## 2.282.0 — 2026-11-12

- Bob can create an assistant for a cluster. Ask for one "for" a cluster you joined; it is hosted on the machine you ask on, in a project of its own shared with that cluster, so its turns run on the cluster's subscription pool when the cluster has one.
- Everyone in the cluster can ask it through their own Bob, from any member machine: the Assistants tab lists it under **Cluster assistants**. It answers with its own sign-ins and keys, which stay on the host.
- Its creator and the admins of the host machine who are in the cluster can edit its name and instructions and delete it.
- Every cluster assistant has an audit log on its host: who created it, who asked it and for what, and who changed or deleted it. The words of an ask and its answer are not written there.

## 2.281.0 — 2026-11-12

- Bob's automatic model choice now picks a model good enough for each prompt, trying models included in a subscription before API-billed ones and then the cheapest. Scores come from public evals.
- Settings → System AI shows each default model's billing and score, listed in the order they are tried.
- Automatic routing for Pi uses only its Codex and Z.ai subscriptions, and Google Antigravity prompts are now routed by thinking level on its default model.
- Added gpt-6.1-terra to the allowed Codex models.

## 2.280.0 — 2026-11-12

- **New conversation** in the control center is now a wizard: project, then title and content, agent, where it runs, and secret accounts. Enter moves to the next field and then the next step, Shift+Enter adds a line, and ⌘/Ctrl+Enter starts the conversation at once. **Control+Option+Shift+N** opens it from anywhere (change it in Settings → Shortcuts).

## 2.279.1 — 2026-11-12

- When difficulty classification failed, the node log now says why, with the HTTP status, the request error or the malformed answer, and logs each retry.

## 2.279.0 — 2026-11-12

- Bob can create an assistant for a job. Tell him what you want it for ("create an assistant that can post on my LinkedIn"); after you press **Create and set up**, the assistant is made on this machine, for you alone, in the **Assistants** project, and sets itself up: it finds out how the job is done, chooses the route, writes its own skill and instructions, and tests them without posting or sending anything. Bob drives the setup and tells you when the assistant is ready.
- When the setup needs a key or token, Bob's chat shows **Enter it**: a box takes the value straight to Secrets, attached to the assistant, and the agent never sees it. A website sign-in appears as the usual sign-in card.
- Once an assistant is ready, its agent can no longer change its own skill or instructions.

## 2.278.0 — 2026-11-12

- Added a Transfer administration action to cluster members, so the current manager can hand over a cluster without the new manager confirming, and the new manager can delete it.
- Sharing a profile for automation now keeps it usable in your own conversations and pools, and automations without a profile of their own fall back to a node administrator's pool.

## 2.277.0 — 2026-11-12

- **The details column's controls are visible and in one place.** The Activity / Files / Git / Tasks / More tabs and the Browser, Terminal, Share and Schedule buttons now have a clear outline and stronger text in every theme, and the four buttons sit directly under the tabs with icons instead of at the bottom of the column. The two "when it stops" switches stay at the bottom.
- Fixed **More** doing nothing in the details column: with a larger Details text size its menu opened off-screen. More is now a tab of its own with Side chat, Story and Activity overview. The same fault in the left column's New and ⋯ menus is fixed.
- The routing preview's module is part of the offline app again, so an installed app no longer misses it.
- Phone: the agent, model and machine chips under a conversation's header have space above them, and the agent's name is no longer cut short.

## 2.276.4 — 2026-11-12

- Webhooks and scheduled tasks created from another node now use the target project owner's subscription pool or profile on the relay or execution node when no shared profile is pinned.

## 2.276.3 — 2026-11-12

- Fixed forcing a queued message that had already changed: the queue now refreshes on its own and says the message's status was updated, instead of asking you to refresh the page.

## 2.276.1 — 2026-11-12

- Google Antigravity now keeps its OAuth credentials in each profile's isolated home directory instead of prompting for the macOS Keychain after sign-in.

## 2.276.0 — 2026-11-12

- Browser sign-in notices now show the conversation title and an Open conversation button instead of raw IDs.
- Added an evidence-based model allocation preview with scoped evidence and recovery checks.
- Added verification of task-only local commits before retiring a worktree.

## 2.275.0 — 2026-11-12

- **Settings is centred.** The section list and the content sit together in the middle of a wide window instead of at its left edge. Sections with tables, maps or long lists get a wider column.
- **The Settings section list is one searchable list.** Every section is a row with its own icon under its group, instead of a line of names under each closed group. Typing in the search box filters the rows in place and lists matching settings under them; the arrow keys and Enter walk the results, and Escape clears the search.
- **Themes are easy to find on the phone.** Appearance is now the first thing in Account, and the phone's Settings list has an Appearance row that shows the theme in use and opens the six theme tiles.
- On the desktop, Settings is a gear button next to the theme button on your name row; the separate Settings row is gone, which leaves more room for the lists.

## 2.274.1 — 2026-11-12

- Removed built-in Quality collection, its dashboard and evaluator controls. Conversation ratings and comments are still saved when marking Done, without starting an automatic learning agent. Review and system improvements can be handled by separately configured scheduled tasks.

## 2.274.0 — 2026-11-12

- **Projects and conversations sit in two columns on the desktop.** The project list is under the places, and the chosen project's conversations have their own column beside it. Both lists page with whole rows and no inner scrollbar; pin and ⋯ show when you point at a row or focus it. `[` and `]` fold each column. A narrow window puts the details column away first, then folds the left column.
- Fixed the conversation list jumping back to its first page a second after you moved to another page. A list keeps its page until the project, search or filters change.
- Fixed the conversation jumping while you type or while the agent works: the message box no longer collapses to one line on every key, and the view stays at the bottom when the pane changes size.
- Fixed padding in the left column: an icon and its label sat above the middle of the selected row's fill, and the AUTO badge on the model chip had an oversized ring.
- The left column no longer rebuilds its groups and re-reads Git status on every redraw of the open conversation.
- Phone: the new-conversation sheet keeps its fields and its Start button above the keyboard, with Back and Next laid out per step; the tapped tab no longer shows a ring cut off by the screen edge; dialogs with fields stay usable with the keyboard up.

## 2.273.5 — 2026-11-12

- **Model routing:** the daily review of the default models is no longer part of the app. The instruction files, the data script and the review instructions in **Settings → System AI** are gone; a review like this is a scheduled task you set up yourself, with its instructions in the task. Model routing itself is unchanged.

## 2.273.4 — 2026-11-12

- Made the Google Antigravity icon readable in light and dark themes so its enabled button no longer looks disabled.

## 2.273.3 — 2026-11-12

- Restored the model-routing dispatch tests that a test-database change had put back to their old project-key version, so the release suite checks routing with the System AI decision credential again.

## 2.273.2 — 2026-11-12

- No change to the app's behaviour. The tests that read or write a node's database directly now go through the same database module the app uses, so they run against PostgreSQL as well as SQLite (`JOINT_BOB_DATABASE_URL`). The SQLite runs are unchanged.

## 2.273.1 — 2026-11-12

- Fixed saving edits to connection pools containing Google Antigravity profiles.

## 2.273.0 — 2026-11-12

- **Model routing:** Bob auto now uses the decision credential from **Settings → System AI** instead of each project's attached secrets, so projects without a TypeSafe key (about 40% of prompts before) are routed again. Twins share the key; a machine that serves a relay can lend its decision model to the relay's machines without the key leaving it.
- **Model routing:** each kind of task has an ordered list of models per agent, cheapest suitable first by API price. When a model cannot run on a machine the next one is tried, and every prompt that is not routed records why. Routing never moves a conversation to another agent. New defaults add Sonnet 5.5 for complex coding, Fable 5.2 for planning, Pi's Z.ai and Anthropic models, and Kiro.
- **System AI** has a Model routing section: an on/off switch for this machine, the relay sharing switch, where decisions come from, the default models and the instructions of the two daily review tasks that run on the Homeserver.

## 2.272.1 — 2026-11-12

- Allowed Google Antigravity profiles to be selected and saved in connection pools alongside other providers.

## 2.272.0 — 2026-11-12

- **A new look for the whole app, on desktop and phone.** Cream cards on a sand background, serif headings, one forest-green accent, in all six themes (System, Light, Sepia, Dark, Midnight, Graphite). Nothing was removed; some actions moved.
- **Desktop workspace.** The left column holds Bob, Inbox, Projects, Board, Automations and Costs (the logo opens Home), then your conversations in three groups: Needs you, Running, To review. The open conversation sits in the middle with its agent, model, effort and machine as chips, and a details column on the right (Activity, Files, Git, Tasks, More). Actions that were toolbar icons are in the conversation's ⋯ menu.
- **Phone.** Four tabs: Inbox, Bob, Projects, Settings. A conversation's settings open as a Details sheet from the bottom, dialogs are bottom sheets or full pages, and controls are at least 44 px tall. Back closes one level at a time: an open sheet, then the section, then the screen.
- **Settings is a page.** Every section has the same head: its group, title, one sentence, where the setting applies, and a line saying changes save as you make them. The shared **Save settings** button is gone; each change saves on its own. Deleting more conversations, or sooner, asks first. Long lists fit the window and page.
- **Search in every dropdown.** Every dropdown opens with a search box that matches letters in order ("op55" finds Opus 5.5); on the phone it opens as a sheet. The workspace search suggests conversations, projects, settings and actions, and the composer suggests commands after `/` and files after `@`.
- **Home and Bob.** Home shows what needs you, what is running and what is ready to review, with **Push it on** on each card. Bob's chat and his tabs are one page.
- The assistant app follows the same look and the theme you chose.

## 2.271.2 — 2026-11-11

- Clarified the browser sign-in confirmation after the website removes its login form.
- Made fullscreen browser sign-in fill the available space on wide screens and follow desktop-to-phone resizing without stretching the page.

## 2.271.1 — 2026-11-11

- Deleting a dashboard in the control center's Dashboard view asks in the app's own confirmation dialog. This release also carries the Dashboard view itself, since 2.271.0 was not published.

## 2.271.0 — 2026-11-11

- The control center has a **Dashboard** view next to **Live agents**: one click swaps the conversations for a dashboard of your own, and one click swaps back. These dashboards cover every project and workspace you can see, not one of them.
- Press **+ New dashboard** and say what you want to see; Bob builds it with the dashboard agent and tells you in the chat when it is ready. Keep as many as you like, switch between them with the chips above the page, and choose the default the view opens with using **Make default**.

## 2.270.3 — 2026-11-11

- Fixed "Only the prompt's author may change it" when you tried to start now, edit or delete a message Bob or one of your automations queued in your conversation. You can manage those now, and one you edit becomes your own message.
- Stepping in makes Bob stand back: when you press Stop, or change or delete a message Bob queued, he stops pushing that conversation on and removes his queued pushes. He starts again when you press **Push it on**, tell him to take the conversation over, or turn on System control for it.

## 2.270.2 — 2026-11-11

- A node that keeps its database in PostgreSQL now keeps settings, sharing rules and names between writes, as a node on SQLite already did, instead of reading them from the database on every request. Any write committed by any process on the node clears them at once.

## 2.270.1 — 2026-11-11

- Fixed the phone's Back button closing the installed app. Chrome skips a history step the page added without a tap, so opening the app on a saved screen, or pressing Back once, left nothing to catch the next Back. Back now goes up one level and stays in the app.

## 2.270.0 — 2026-11-11

- Bob now gets stuck conversations going again. A shell command that prints nothing for 30 minutes is stopped as hung, so the agent carries on instead of waiting hours for it. A turn with no input or output for 30 minutes is stopped as before, and now Bob tells the conversation to check what it left hanging and continue, on the same account and subscription pool, and says so in his chat. After 3 restarts in 6 hours he leaves it to you.

## 2.269.0 — 2026-11-11

- System control: put any conversation in Bob's hands with your instructions. Write your standing instructions in Bob's settings, and turn on **System control** in a conversation's Auto respond dialog, with anything you add for that conversation. Bob drives it firmly: he decides for you, answers the agent, approves its plans and keeps it going, with no limit on answers, until the work is ready for review, needs a password or sign-in only you have, or reaches an irreversible step.
- It runs on the conversation's own model and subscription pool, so when an account reaches its limit both the agent and Bob move to the next one. It keeps going after restarts and updates.
- **New conversations start under system control** in Bob's settings puts every new conversation under it; it is off by default.

## 2.268.0 — 2026-11-11

- Added Google Antigravity profiles to Connections, with scoped assignments and separate native sign-ins on each execution node.

## 2.267.4 — 2026-11-11

- Fixed built-in file sync on Linux missing changes inside folders it had created itself while downloading. Those folders were never watched, so a file someone added there later, such as a worktree's conversation marker, was not sent to the other machines until a full rescan.

## 2.267.3 — 2026-11-11

- Fixed a node that keeps its database in PostgreSQL failing every database call with "PostgreSQL worker answered out of turn" until it restarted. A late wake-up from the database worker was taken as the answer to the next query, and from then on each query read the answer meant for the one before it.

## 2.267.2 — 2026-11-11

- Fixed Bob continuations using the person’s subscription profiles and allowing them to manage the queued prompt.

Every deployment is a version. The newest section must always match the
`version` field in `package.json`; the pre-push hook writes it for you.

## 2.267.1 — 2026-11-11

- After "Check that backups can be written" succeeds, a backup problem shown under the backup settings goes away at once, not when Settings is opened the next time.
- A command-line deploy that is interrupted now removes its work folder, and every deploy first removes work folders that are a day old. Deploys that were killed had left them in the home folder, about 1 GB each.

## 2.267.0 — 2026-11-11

- The hourly clean-up can back a conversation up before it deletes it. In Settings > Account > Conversation history > "Backup before deleting", choose a folder on the machine or an S3 bucket, and for how many days a backup is kept (30 unless changed; 0 keeps backups for good). A conversation then stays in the app for the retention days, stays as a backup for the backup days, and is gone after that. Backups are off until a place is chosen, so nothing changes on a machine until its admin turns them on.
- A backup is one `.tar.gz` per conversation with its transcripts, sub-agent transcripts and tool results at the paths they had, and a `conversation.json` with the project, title and dates. Any archive tool opens it. The app does not list backups or restore them.
- If a backup cannot be written, the conversation is not deleted and the reason shows under the backup settings. "Check that backups can be written" tries the folder or the bucket before you save. A folder inside a project or inside an agent's transcript folder is refused when it is saved.
- Not backed up: a conversation you delete by hand, an empty conversation, and Joint Bob's own background runs. Pinned conversations are still never deleted.
- S3 sign-in is an access key (the secret is stored encrypted and never shown again) or an AWS profile on the machine, which needs the AWS command line tool. An S3-compatible service can be used by giving its address.
- Fixed a machine stalling for seconds at a time when it holds a very long conversation. The quality analysis read the whole conversation again after every reply it checked, and reading a long transcript held up everything else. It now reads the conversation once, and long transcripts are read in small steps (seen on a machine with a 170 MB scheduled conversation).
- Fixed a harness version check that did not answer staying behind as a process.

## 2.266.1 — 2026-11-11

- Made the model used after switching subscription profiles optional, with one choice per harness and a compatible default when the chosen model cannot run.

## 2.266.0 — 2026-11-11

- A node can keep its database in PostgreSQL instead of SQLite. Set `JOINT_BOB_DATABASE_URL` in `~/.joint-bob/env` to a PostgreSQL 16+ database of the node's own and restart; the node starts with that database empty. Without the variable nothing changes. The start-up log names the database without its password. See docs/postgres-node-database.md.
- The update check counts a PostgreSQL node's interrupted turns from PostgreSQL. When it cannot read them it waits instead of updating the machine, and it does not back up a PostgreSQL database as if it were `node.db`.
- Fixed deleting a conversation failing with an error on a PostgreSQL node, and on that node deletes now remove the transcript and queue the rest of the delete.
- Fixed quick-note reordering and webhook memory agents losing their environment on a PostgreSQL node.
- Fixed quality analytics failing on a PostgreSQL node.

## 2.265.1 — 2026-11-11

- This version carries everything listed under 2.265.0, which was never published: one of its release checks did not finish on Linux. Nothing in the app itself differs from what 2.265.0 describes.

## 2.265.0 — 2026-11-11

- Deleting a conversation now removes everything that belongs to it: every copy of its transcript wherever it lies, its sub-agent transcripts and tool results, unfinished transfers, its title, labels, queue, review state and the logs of its background tasks. A machine that holds a copy does the same when it hears of the delete. Before, only the transcript and the record went. Cost history is kept.
- Fixed the hourly clean-up removing a conversation from the list as "empty" when its transcript lay in a folder the project no longer uses, for example after a project moved. The transcript stayed on disk. Conversations this happened to are left untouched and are counted as "held back".
- Settings > Account > Conversation history has a new group that says what the clean-up covers. Until now it only checked the conversations a project's list still shows, so most old conversations were never removed. Six boxes, all off, widen it: older conversations, old transcripts without a record, conversations started by schedules and webhooks, conversations of finished tickets, files left behind by earlier deletes, and Joint Bob's own background-run transcripts after 7 days. "Show what would be deleted" lists the numbers first. Nothing more than before is deleted until a box is ticked and saved.
- The audit log no longer gets a row every time credentials are checked and nothing was sent.

## 2.264.0 — 2026-11-11

- Lists, opening a conversation and work between machines ask the database far less. Joint Bob now keeps what it read (a project, who may see it, your settings, conversation names) until something is written, instead of reading it again thousands of times a second. On a busy machine these lookups were about a third of the server's work.
- Opening a list of conversations no longer writes to the database when nothing changed.
- Updates arrive sooner. A machine that was finishing a turn when an update came out used to wait six hours before trying again; it now tries every three minutes until the turn ends.

## 2.263.0 — 2026-11-11

- Joint Bob does much less background work between machines. It no longer reads its whole history of changes again every five minutes to check that another machine has everything (on one machine this took half of the server's time). It also no longer takes one slow answer from another machine as that machine going away and coming back, which restarted the whole catch-up every few seconds.
- Shared skills are checked by looking at their folders instead of reading every file. Answering another machine's "which skills do you share" took up to ten seconds on a busy machine and now takes well under a second.
- Commands that agents run get the lowest CPU priority, so Joint Bob and your own apps stay responsive while agents build and test.
- For work on Joint Bob itself: a machine runs only a few test runs at once (a quarter of its cores); the others wait and say so. See TESTING.md.

## 2.262.0 — 2026-11-10

- You can delegate work to Bob. Tell him in his chat, for new work ("build the dessert menu in DAK and delegate it to Bob") or for a conversation you name ("take full control of the menu conversation and see it through"), and press **Start and delegate** or **Delegate it**. The agent is told to implement, fix and verify the work end to end, to ask you only for access, a decision only you can make or a risky step, and to end with a review report. Bob answers it, pushes it on and checks its work himself, with his own agent, at every stop.
- Delegated work comes back to Bob's chat when it is ready for review, with what Bob checked and the agent's report, and **Open** and **Done**. A reply to it is your review: it goes into the conversation and Bob drives the work on until it is ready again. It also works for a conversation that runs on your other machine.

## 2.261.1 — 2026-11-10

- Fixed the release check that blocked 2.261.0: the Antigravity sign-in screen is now part of the app's offline copy like every other screen.

## 2.261.0 — 2026-11-10

- Added Google Antigravity as a separate coding agent, with automatic installation and updates for its official CLI and native Google sign-in from Harness settings.

## 2.260.1 — 2026-11-10

- Fixed Stop during Claude setup allowing a turn to start after cancellation, and completed the queue-pause checks blocking release of the Pi startup pool fix.

## 2.260.0 — 2026-11-10

- New look, Paper: warm cream panels on a sand background, headings in a rounded serif (Young Serif), text in DM Sans, and one forest-green accent for what you can act on. All six themes keep working, each with its own Paper colours.
- Small labels and section titles are no longer set in monospaced capitals: section and group titles use the serif, badges and pills the regular text face.
- Your own messages sit on a warm neutral fill, and the new-conversation buttons on a quiet fill, so each agent's colour stays visible.
- The two fonts ship with the app, with their open-font licences, and are cached for offline use like the rest of the app.

## 2.259.6 — 2026-11-10

- Bob finds a conversation you name by its title, however long it has been idle. Asking him to trigger or message one that was neither on the board nor among its project's latest conversations reached nothing, so he only answered; now he offers to send it (**Send it**), typos in the name included.

## 2.259.5 — 2026-11-10

- Updates work again. Versions 2.259.1 to 2.259.4 never reached any machine: a change to what Stop does had been published with two unfinished lines from other work, so the release checks failed each time. This version carries everything those four contained.

## 2.259.4 — 2026-11-10

- Fixed Pi conversations starting on another node without checking that node's configured default subscription pool.

## 2.259.3 — 2026-11-10

- A team's member roster is reachable on wide screens again. The Assistants tab was hidden at 1700 px and wider, which hid where a team's members are picked; in a team it now stays, named Team members. Creating a team opens it there.
- You can delete an assistant from its Settings. If it belongs to a team it leaves that team, and the next remaining member coordinates if it was the coordinator; a Telegram bot it served is disconnected.

## 2.259.2 — 2026-11-10

- Stop now pauses the conversation's queued messages instead of letting them run next, and shows "Stopped. Queued messages paused." Send a new message to resume the queue. The paused state follows the conversation to your other machines.
- Stop now also ends the conversation's background tasks and auto respond. If some tasks cannot be stopped, the queue stays paused and you are told to check Tasks.
- Error notices now fade after 8 seconds instead of staying until dismissed.
- Notices stay visible when a dialog opens or closes, not only errors.

## 2.259.1 — 2026-11-10

- Fixed browser sign-in notices appearing again after every page reload. New sign-in requests still notify, and pending sign-ins stay available in their own conversations.

## 2.259.0 — 2026-11-10

- The old sync tool is no longer part of Joint Bob. Every project shared with another machine is copied by Joint Bob's own file sync; there is no engine to choose, nothing to move between, and nothing extra to install. The the old sync tool settings, the "Move to built-in sync" controls and the installer step are gone.
- After this update each machine removes the folders Joint Bob created in the old sync tool (those named `joint-bob-…`), once. Your files stay where they are, and the old sync tool itself and any folders you set up yourself are left alone. A project that was still on the old sync tool is checked against the other machines and then synced by Joint Bob; nothing is deleted by that check.
- Until every machine that shares a project runs this version, a machine on an older version does not receive that project's changes, and the two machines show a file sharing error for each other. Both clear when the older machine updates.
- A project that is not shared with another machine now reads "Not shared" instead of "Unavailable". A machine that joins with many projects takes them over one at a time instead of scanning all at once.

## 2.258.2 — 2026-11-10

- Fixed the browser sign-in card missing sign-in forms that submit to the same page, such as Microsoft's sign-in, and picking a hidden password-manager field instead of the visible one. Forms that open in a new window are still left alone.

## 2.258.1 — 2026-11-10

- Teams built from your own assistants go out with this version: 2.258.0 was held back by a release check. Team work now opens in the team's shared project, so every member can read it, while each member keeps its own instructions, skills, MCP servers, logins and tools. A picked assistant also stays in its owner's assistant list.

## 2.258.0 — 2026-11-10

- Teams are now made of your own assistants. Pick any of your assistants on the team's machine and give it a role name you choose; that name is its Telegram command (`/qa`, `@qa`). The fixed six roles are gone, and existing teams keep their six members with Bob coordinating.
- A picked assistant brings everything it has: its instructions, skills, MCP servers, browser and saved logins, terminal and model. Team work runs as its owner, in the team's shared project, in conversations kept apart from its personal ones. Each member card shows what it uses, and only an assistant's owner can add it to a team. The separate team-level MCP, browser-profile and plugin shares are removed.
- A Telegram agent can serve a team. In the assistant's Telegram section, choose a team: the team then answers through that bot and the assistant coordinates it. Choosing "No team" gives the bot back. The bot's command menu follows the member list.

## 2.257.0 — 2026-11-10

- Fixed the browser sign-in card failing on pages with more than one form, such as Joint Bob's own login behind a dialog. While a dialog is open, only forms inside it count. When the page rules still find no sign-in step, System AI (Settings → System AI) picks the username, password and button, and the card uses that choice only when it is confident. Typed values are never sent to it, and if System AI is unavailable the card stays unsupported as before.

## 2.256.4 — 2026-11-10

- Fixed the team picker in the control center staying empty after a reload or when opened with the shortcut. It now fills however the control center opens, and says *No cluster yet: create one under Clusters* when no cluster exists. A failed load is retried the next time you open it.

## 2.256.3 — 2026-11-10

- The new-conversation dialog can launch an EC2 node. On the "Choose where it runs" step, tick one AWS secret account, enter a region, instance type and, so you can get in, an existing key pair and security group, and choose **Launch EC2 node**. Joint Bob runs the AWS CLI with only that account's keys and starts an Ubuntu machine that installs Joint Bob on first boot. Joint Bob opens no inbound port itself. You still sign in to the new node, create its administrator and pair it. AgentCore is not supported yet.

## 2.256.2 — 2026-11-10

- Fixed opening a Pi conversation saved on a model this machine has no sign-in for. On a subscription pool it now opens on its saved model, and the pool sets the model for each turn, instead of failing with *No API key for…* and retrying forever.
- Fixed the file sync worker restarting in a loop after many worktree deletion records piled up. The records are now cleaned up a page at a time, oldest first, with pauses in between, so sync keeps running.

## 2.256.1 — 2026-11-10

- Asking Bob to have one of your conversations do something now works the way you type it. *I want the internal assistant conversation to fix this*, with typos such as *conversatoin*, reaches Bob's agent when his decision model is unsure, and he offers to send it (**Send it**) instead of only answering.
- What you attach goes with it: the screenshot or file reaches the conversation with your message (*With image.png.*), and a conversation Bob starts this way gets it too.
- A conversation that runs on your other machine can be asked from this one. The press carries the message and its attachments to that machine, and the answer comes back to Bob's chat. Update both machines.

## 2.256.0 — 2026-11-10

- Team assistants gained access to the MCP servers and plugins that the host account shares with the team, and each role picks which ones it uses. Revoking a share cuts access off on the next call, and a plugin with Claude-only parts is refused rather than half-loaded.
- Added team browser profiles, which a person signs in to by taking over the browser. Nothing is copied from the host account, and team browsers never receive website credentials.

## 2.255.0 — 2026-11-10

- Projects still on the old sync tool moved to built-in sync as soon as the move is safe, instead of waiting 24 hours for their files to match. Files that differ are kept in both versions, a file a machine lacks is never treated as deleted, and a machine that is away no longer holds the move back. A project held on the old sync tool by hand moves too. A move still waits while a machine cannot take part, ignore rules differ, a task or merge is running, or the old sync tool does not answer.
- Worktrees now download their files only on the machines that use them, so every machine no longer fills up with copies of every worktree. Each worktree is still listed everywhere. A conversation opening in a worktree waits up to 20 seconds for its files, and is refused while more than 50 are still arriving. Deleted worktree folders no longer reappear, and their leftovers are cleaned up.
- Conversation history is pulled from peers only when it changes, and shared skills and scoped credentials are sent only when they change, which cuts background load on every machine. Shared skills with a name conflict are refused before they download.
- Usage events older than 14 days are no longer copied between machines; each machine keeps all of its own usage history.
- Fixed Joint Bob exiting when messages arrived just after a conversation change had finished.

## 2.254.6 — 2026-11-10

- Only you take yourself out of the control center: **Esc** twice, **Exit**, or its shortcut. A page that reloads, after an update for example, used to come back to the control center and then jump to the chat when it took over its open conversation from a machine that looked offline (*Switched to this node*). It now stays in the control center and opens the conversation behind it. A conversation that disappears from the list, or one you take ownership of over the board, no longer takes you out either.

## 2.254.5 — 2026-11-10

- Success notices are green and appear in the top-right corner, like error notices, instead of a plain grey box. Errors stay red.

## 2.254.4 — 2026-11-10

- Bob auto now picks the model for Pi conversations on a subscription pool. Routing tried to switch the model before the pool chose an account, which failed with *Selected subscription pool requires pool-aware execution*, so the turn quietly stayed on the current model. The routed model is now saved for the turn, and each pool account switches to it after signing in.

## 2.254.3 — 2026-11-10

- On a phone, Settings opens on a list of sections, and each section opens full screen with a back button in place of the old section dropdown. Section content uses the full width, and the sub-tabs of Connections stay on one row that scrolls sideways.

## 2.254.2 — 2026-11-10

- A Pi conversation on a subscription pool moves to the next account again when one runs out or loses its sign-in. Rolling back before the next account tried to switch the model with no account signed in, so the turn failed with *Selected subscription pool requires pool-aware execution* and the real failure was hidden. The rollback now only rewinds the conversation, and each account sets its own model.

## 2.254.1 — 2026-11-10

- Bob answers again when a subscription pool moves his turn to another provider, and so does any Pi conversation. After the switch, the pool's fallback model ran with reasoning off, which Claude Opus 5.5 and GPT-6.1 Sol do not offer, so the turn failed with *Pi reasoning level is not supported*. A turn that switches now keeps its effort, or runs at the nearest one the new model offers.

## 2.254.0 — 2026-11-10

- Added cluster-shared teams with Bob, Product, Designer, QA, PR reviewer and Technical Support, running on one host with separate Pi settings, uploaded skills and files, without adopting personal assistant history or resources.
- Added one-bot Telegram setup, expiring QR/link enrollment with account confirmation, explicit group binding and durable discussion history. Only verified current cluster members can start work or read team conversations; received revocations also disconnect live readers.
- Bob acknowledged accepted requests, coordinated private specialist assignments and posted final results. Direct specialist requests received labelled replies. Configurable monitoring thresholds controlled when Bob acted, asked or stayed silent; uncertain deliveries were retained without automatic replay.
- Added sourced, revisioned shared subject memory and team configuration, activity, decisions and memory views in the control center, with phone-sized pagination.
- Fixed shared secrets failing to reach a third node when another credential belonged to a twin-owned workspace mirror.
- Kept browser login challenges visible with accurate human-control status.

## 2.253.3 — 2026-11-09

- Pressing a button in Bob's chat shows at once that it is being done. The item's buttons and box give way to a spinner and how long so far (*Telling it to go on, with your instructions… 2 s*), and the item leaves as soon as the press is done. A press that fails brings the buttons back, with what you typed, and says why.
- **Push it on** is answered as soon as the conversation has the push in its queue, instead of when its turn starts. A press on a message from your other machine clears the item here at once, instead of only after it syncs back.

## 2.253.2 — 2026-11-09

- Releases go out again. The secure sign-in card is now drawn the way the rest of the app is, without parsing markup from text, which a release check requires; 2.253.0 and 2.253.1 were held back by it and ship with this version.

## 2.253.1 — 2026-11-09

- Bob's chat says what came of a conversation within a few seconds of its turn ending: Bob now checks it after about 3 seconds instead of 20, and the board moves its card under **Needs you** as soon as he finds it waits for you. When his decision model is unsure, his own agent still takes a little longer to decide.

## 2.253.0 — 2026-11-09

- Browser sign-in now appears as a card inside the conversation instead of taking over the screen. It shows the website and the current login step, sends your username and password straight to the browser without passing through chat, the agent, or logs, handles multi-step logins, and lets the agent continue once you finish. CAPTCHAs, passkeys and two-factor prompts still open the browser for you to complete.
- Made Quality analytics faster, applied filters automatically, grouped repeated collection failures with recovery guidance, and linked findings to their source conversations.

## 2.252.1 — 2026-11-09

- Kept ownership buttons together and moved them below the message on narrow screens, so the message stays readable on phones.

## 2.252.0 — 2026-11-09

- Bob can now operate more of the app from his chat, each change after your button. He stops what a conversation is doing, turns its auto respond on or off, changes its agent, model or effort ("switch the slice 10 conversation to Opus 5.5 with high effort"), and attaches a secret account to it beside the ones it has. In a project he shows where its git stands with its open pull requests, merges, closes, reopens, approves or comments on a pull request, adds a task to its Tasks list (and starts it when you say so), and saves a quick note to start later.

## 2.251.2 — 2026-11-09

- Limited rule suggestions to five pending at a time, skipped generic advice, and stopped repeating rules you had already seen or dismissed.

## 2.251.1 — 2026-11-09

- **Push it on** shows once while its box is open, under the box; the duplicate button above it did nothing.
- Pushing with instructions a conversation on a machine that has not updated yet now says so, instead of failing with "Invalid press".

## 2.251.0 — 2026-11-09

- Reopening a conversation while it was already switching to this node no longer shows a duplicate-transfer error beside the success message.
- **Push it on** in Bob's chat first asks what to tell the agent as it goes on. What you write goes first in what the conversation is told, before Bob's usual push, and Bob's next check judges the work against it; leave it empty to push it on as before.

## 2.250.0 — 2026-11-09

- Webhook calls no longer go to Bob's chat (or to Telegram): no urgent alerts, snoozes or "needs you" items. Each call is kept in the **webhook log**, opened from the list button in Bob's header, with how the conversation it started ended (settled, in hand or needs you) and a button to open that conversation. Webhook items already in the chat are cleared when the update starts, and calls are no longer rated as they arrive.

## 2.249.0 — 2026-11-09

- Updates and fresh installations now download public packages from `germanilia/joint-bob-releases`, without a GitHub token, account, or Homeserver connection. Development source and Git history stay private.
- The same verified migration package is published to the old `iliagerman/joint-bob` feed, so existing public-feed installations switch to the new repository after updating. Old token files and cached releases do not interfere with the public feed.
- Preserved the latest System AI settings, mobile navigation, and browser sign-in improvements when joining development in the private repository.

## 2.248.0 — 2026-11-09

- Automatic updates now check the private `germanilia/joint-bob` release feed hourly. Each machine uses its own read-only GitHub token, saved with `joint-bob update-token` on stdin; tokens never leave that machine or follow GitHub's download redirect.
- Failed private update checks stay visible and cannot install stale public releases. CI mirrors the same verified release assets to the public legacy repository during migration, without copying private source history.

## 2.247.3 — 2026-11-09

- Browser sign-in now uses the actual website throughout multi-step authentication instead of copied login fields, and opens full-screen on desktop with manual confirmation before returning control.

## 2.247.2 — 2026-11-09

- Back on a phone now goes up one level instead of replaying every screen visited, and does nothing on the Projects screen. The control center returns to Projects.
- The personal assistant page follows the same Back rule: a group or request returns to its list, and the first screen stays put.

## 2.247.1 — 2026-11-09

- Kept browser sign-in popups dismissible while connecting, with a retry button when the browser machine is unavailable.

## 2.247.0 — 2026-11-08

- Added Settings → System AI for internal agent choices, saved system decision credentials and login profiles, shared with trusted twins without exposing keys to project agents.
- Kept Quality collection enablement and collected insights local to each machine, independently of shared evaluator settings.
- Fixed the Quality page on phones with an aligned collection checkbox, full-width filters, readable action buttons and collapsible details.
- Made Quality's automatic saving explicit with inline progress and errors, and removed its unrelated Save settings button.
- Fixed settings staying on Saving while waiting for conversation-list refreshes after the changes were already saved.

## 2.246.3 — 2026-11-08

- A failed private update check remains visible in Settings even when a previous check cached a release. Update buttons no longer offer a stale release while access is failing.

## 2.246.2 — 2026-11-08

- Updates now use the private `germanilia/joint-bob` release feed with a machine-local GitHub token, configured through `joint-bob update-token` on stdin. Tokens stay off download redirects and out of shared settings.
- Automatic update checks run hourly. Missing or revoked access is reported without falling back to cached public downloads.
- The private repository's release pipeline can mirror verified release packages to `iliagerman/joint-bob` during migration, without pushing private source history there.

## 2.246.1 — 2026-11-08

- An update no longer fails with a bare "Installation failed with status 1" while this machine is still finishing a conversation turn that an earlier update interrupted: it stops before downloading anything, says what it waits for, and that stopping the turn lets it update now. The service's own reason for refusing an update is kept in the message too.

## 2.246.0 — 2026-11-08

- Marking a conversation done answers at once, with or without a comment. For Good or Bad, what to learn from it is worked out in the background, and the page says once when that finished or failed; before, the request waited up to a minute for it.
- The board and Bob's chat draw each project in its own color again: the color chosen in a project's settings is used (the board had dropped it), and projects without one get a color no other project has. Eight more colors (orange, yellow, lime, cyan, indigo, purple, pink and brown) can be chosen for projects, conversations and worktrees.
- **+ New conversation** on the board opens the quick note form to start a conversation now, in any project, with the agent, model and machine you choose, and you stay on the board.
- When Bob is sure you asked for work but cannot tell which project, he asks, with a button for each likely project that starts your request as written, and **Another project…** that opens the New conversation form with it.

## 2.245.0 — 2026-11-08

- API errors now identify the failed request, distinguish timeouts from unexplained interruptions, and keep diagnostics in Settings logs without request query values, headers or bodies. Only confirmed caller cancellations are hidden; interrupted writes warn that the change may already have taken effect.
- Bob follows each webhook call to the conversation working on it and clears the call from the bell and the chat once that conversation settled it (fixed it, found an existing fix, or found nothing wrong). What still needs you becomes one item in Bob's chat about that conversation, and a call whose work is still going waits in the bell saying which conversation is on it. Calls already waiting are matched to their runs and checked once after this update.
- An urgent webhook call that is already in hand no longer posts a new alert: its webhook started a conversation on it, another conversation works on it, or it repeats an open alert, which counts it instead. An alert nobody acted on for 6 hours moves to the bell.
- Bob's note that he told a conversation to go on leaves the chat as soon as the conversation runs again; the board shows who drives it.
- ✓ Done is on every card on the board, running ones too: a working conversation is stopped first, on whichever machine runs it, then closed. Bob no longer pushes on a conversation that was marked done.

## 2.244.0 — 2026-11-08

- Allowed webhooks to run on and transfer to machines sharing their project through a cluster, workspace or project grant, including relay hosts, while keeping unrelated projects and private credentials inaccessible.
- Made scheduled tasks respect remote execution permissions when Run now is requested on another machine.

## 2.243.0 — 2026-11-08

- Bob's chat keeps your place when you dismiss, snooze or answer an item, instead of jumping to the newest message. It still follows new messages while you are at the bottom, and goes to the end when you send something or change a filter.
- A card on the board that waits for you can be closed from the board: every card whose agent is not working has a ✓ Done button at its top right, beside its color. Before, only cards waiting for review had one.

## 2.242.2 — 2026-11-08

- Test machines keep their sample conversations: they no longer mark them done a minute after starting or delete them five minutes in, so long browser test runs no longer lose the conversations they open.

## 2.242.1 — 2026-11-08

- Conversation lists and opening a conversation are faster again on a machine that shows many conversations from your other machines. Looking up each one's usage read the whole project's usage history; it now reads only that conversation's.

## 2.242.0 — 2026-11-08

- The Activity overview makes the voice for every line before it starts, and shows how many lines are ready. A voice slower than speech, such as the open-source voice on a small machine, no longer stops the movie at each slide. A rewritten movie and the answer to a question are voiced before they play.
- Running conversations on the control center's board show their **Running** badge again. A later change had dropped it from the cards.

## 2.241.1 — 2026-11-08

- Scheduled-task errors keep the visible error notification introduced alongside the machine-transfer controls.

## 2.241.0 — 2026-11-08

- Webhooks now let you choose their machine while creating them and transfer them to another trusted cluster machine with their settings, files, skills, memory and call history. A transfer gives you a new address for the sender; active runs must finish first. Scheduled tasks show their machine and offer an explicit transfer action.

## 2.240.1 — 2026-11-08

- Included the quality analytics page in the offline app assets so releases pass packaging checks.

- Fixed built-in file sync upgrades to preserve existing sync state while enabling the faster backlog picker.

## 2.240.0 — 2026-11-08

- Added opt-in machine-local quality analytics with Claude and Jev, historical backfill, issue drill-down, and retained lessons and metrics without a transcript archive.
- Fixed learning for Done conversations beyond the history list limit and made error alerts red, stacked in the screen corner, and persistent until dismissed.

## 2.239.0 — 2026-11-08

- Every running conversation on the control center's board is marked **Running** on top of its card, in green with a ring that turns, so you can see at a glance which ones are still working. It stays while the agent works or its background tasks run, and keeps turning smoothly as the board refreshes.

## 2.238.2 — 2026-11-08

- Settings shows the **Background agent** choice again. 2.238.0 removed it from the page by mistake, along with the checks that rely on it.

## 2.238.1 — 2026-11-08

- A release pushed from your homeserver is now deployed to both machines when an earlier deployment from the Mac is still waiting for a busy machine. Before, that deployment stopped and both machines stayed on the old release until the next push from the Mac.

## 2.238.0 — 2026-11-08

- Bob's chat keeps up with what each conversation does now. A message about a conversation shows where it stands, as on the board: **Running now**, **Waits for you** or **Done · ready for review**. It changes as soon as the board does, so a conversation that started again after an update no longer looks stopped.
- Bob checks his open items again as soon as a conversation starts or ends a turn, and after each of his own checks, instead of only every 2 minutes. His note that he told a conversation to go on now leaves once he has checked the turn he pushed; his next message or the board says how it went.
- A conversation that waits for you stays under **Needs you** on the board, and its item stays in Bob's chat, until you answer it, close it or dismiss it. Opening it to look no longer takes it away. Clicking a waiting card, or a message that asks you something, opens the conversation with you in control, ready to answer, with no separate **Take control** step.
- Scheduled tasks work like meetings in a calendar. A task can run **Once** on a date and time, or repeat every hour, day, week or month, from a first day until an optional last one. A monthly task repeats on its first day's date and skips months without that day. Set this in the scheduled tasks editor or the Automations tab, or ask Bob, for example "add a scheduled task to send the invoice report on the 1st of every month at 9:00 until June". The list shows a task's first and last day, and a one-time task that already ran says it has no more runs.

## 2.237.0 — 2026-11-08

- File sync between your machines no longer stalls when another project has a large backlog of files waiting for a peer. Its worker spent about 13 seconds on every pass walking that backlog, so the other machine's requests timed out and changed files stopped arriving.
- Shared conversations no longer hold up the rest of the work between your machines, and a conversation that grew on the machine that owns it now fetches only its new part instead of the whole transcript again.
- Your machines stopped sending account details to a relay server every 15 seconds only to be refused. Sharing changes that a later change replaced are no longer resent, and other refused deliveries wait before trying again instead of retrying every 2 seconds.
- A finished conversation whose learning step failed now tries again after an hour, waiting twice as long each time up to a week, or a day at a time when no decision-model key applies. It no longer retries every hour without end, and the same error is no longer written and sent to your other machines each time. A summary or learning run on a model that does not offer the agent's default effort now uses the nearest effort that model offers.
- Agents start with less work on the server, which stays responsive while they run. Fewer files are read for each launch, a git check runs only when the repository changed, secret files are written only when they changed, and GitHub App tokens are refreshed in the background before they expire.
- On a Mac, the server's own log files are trimmed every hour instead of growing without limit.
- Joint Bob no longer installs its own the old sync tool beside one you already run. The two used to fight over the same folder, and the loser restarted every 5 seconds for days.
- Bob can now send a message to a conversation on the board even before its transcript appears in the list.

## 2.236.0 — 2026-11-08

- Conversation lists and opening a conversation are much faster on a machine with many Pi conversations. A project's list now reads only that project's Pi transcripts, and skips the ones Joint Bob's own background work leaves behind, instead of opening every Pi transcript on the machine each time.
- When your other machine asks for one conversation or its transcript, the project's conversation list is reused instead of being rebuilt from its whole history for each request.
- Joint Bob's own background work no longer assumes Pi. Bob, titles, icons, knowledge cleanup, summaries a conversation's own agent cannot write, and the sync check and dashboards when they have no agent of their own now run on an agent that is signed in on that machine. Settings has a new **Background agent** choice: Automatic takes Pi, then Claude, then Kiro, whichever is signed in, at its default model and effort; or pick an agent, model and effort yourself.
- Credentials for TypeSafe, Tavily and Azure are now shared with your other machines like the rest, and one credential that cannot be shared no longer stops the others from being shared.

## 2.235.0 — 2026-11-08

- Each project on the control center's board is drawn in its own color, the one chosen in the project's settings, so projects tell apart at a glance. Its chip in the project filter and its messages in Bob's chat have the same color. A project without a color gets one from the same palette; choose another in its settings when two look alike.
- Bob's chat now sits on the left of the board. **⇄** in its header still moves it to the right, and the board remembers that.

## 2.234.0 — 2026-11-08

- Every message in Bob's chat now has **Reply**, **Done** and **Dismiss** besides its own buttons. A reply to a message about a conversation goes into that conversation as you, even when it runs on your other machine; a reply to anything else goes to Bob. Done closes the conversation, and Dismiss only clears the message. What you type in a reply stays while new messages arrive.
- Messages in Bob's chat that had lost their buttons without being cleared, left behind by an older version on one of your machines, are cleared automatically.
- Switching projects quickly in the project overview no longer shows the previous project's conversations, so opening one opens the right one.

## 2.233.2 — 2026-11-08

- Conversation titles read in title case in every list, the chat header and the Review jump, and abbreviations such as UX and API stay in capitals. Titles you type keep their stored text.
- On a phone, Back goes up one level: from a conversation to its project's list, then to Projects, instead of back through every place you visited.

## 2.233.1 — 2026-11-07

- On a phone, tapping the control center's chips works the first time while agents run. The chips, the agents sheet and the chat's project lists were drawn again every few seconds, so a tap often missed and an open list closed; they now change only when what they show changes.
- Bob can write or update conversation summaries: "write the summary of the slice 10 conversation", or of several at once. He posts each summary in his chat when it is written. A conversation on another of your machines gets its summary written there, so every board shows it.

## 2.232.0 — 2026-11-07

- Joint Bob installs and keeps its own Kiro CLI, so Kiro no longer needs Kiro installed on the system. Each download is checked before it replaces the working copy, and a missing copy is restored automatically.
- Kiro can be turned off per machine in Settings, and a Kiro path that is unavailable no longer blocks saving other settings. While it is off, no new Kiro runs, background checks or updates started, and saved conversations stayed readable.

## 2.231.0 — 2026-11-07

- Bob's chat keeps only what still waits for you. Press a button on an item (Done, Abandon, Push it on…) and it shows a check with what you pressed, then slides out of the chat as the rest closes up. A conversation's card marked done leaves the board the same way, and the other cards glide into place. Done and Abandon no longer add a message of their own.
- Bob checks his open items again every 2 minutes, and at once when you review or close a conversation, answer a Guardian step, or write to him. An item about a conversation you marked done, looked at or answered, or one a newer item replaced, is cleared. For the rest, the decision model reads what happened since (your later messages, Bob's answers, the items cleared after it) and clears an item only when it is sure; unsure keeps it.
- The new **Cleared** filter in Bob's chat lists cleared items with when and why, so nothing disappears without a trace.

## 2.230.0 — 2026-11-07

- Cards on the board show the summary and what the turn is doing now for conversations that run on another of your machines. Before, the board read summaries only from the machine it was opened on, so those cards said "Finished. Open it to review." even though the other machine had a summary. The board now asks that machine, once per machine each time it is drawn.
- Bob looks things up before he answers. He knows where each conversation runs, whether its card has a summary, and where the transcript is for one his machine runs. He can read files but change nothing. When one of your projects is Joint Bob's own source, he reads its docs and code to explain why Joint Bob shows or does something, and says what he checked.

## 2.229.1 — 2026-11-07

- Conversation titles named by the agent read in title case, and abbreviations such as UX and API stay in capitals. Titles you type are kept as you wrote them.

## 2.228.0 — 2026-11-07

- Hovering a card on the board opens its brief beside it, in larger type: the whole title, what the turn is doing now, and the summary laid out by section (Goal, Done so far, Current state, Open questions) as in the conversation's Activity panel. It stays open while the pointer is on it, so a long one can be scrolled, and it follows its card when the board refreshes. It replaces the small browser tooltip that showed the summary as one paragraph.

## 2.227.0 — 2026-11-07

- Text on phones is larger: conversation and project titles, the Bob menu and messages are easier to read. Project paths no longer show under project names on phones.
- On phones, Bob's button sits in the top bar instead of floating over the text, and its menu opens from there. Editing a queued message takes the whole screen, with Save and Cancel at the bottom.

## 2.226.1 — 2026-11-07

- Bob now acknowledges a message as soon as you send it ("Got it. Working on …", with a running timer) until his answer comes. The waiting sign used to disappear as soon as your message was saved, so nothing showed that Bob was working.
- Your message no longer shows twice in Bob's chat when his answer arrives.

## 2.226.0 — 2026-11-07

- In Bob's chat, a message about a conversation is now a card in its project's own color. The project and the conversation's name are on top (click the name to open it), then how much it matters, who raised it in plain words ("Bob checked it when it stopped", "Guardian holds a risky step for your OK") and when, then what it says. The card no longer repeats the conversation's name in its text.

## 2.225.0 — 2026-11-07

- The Activity overview's movie is written from the commits a conversation made and pushed, as they were committed. A conversation that pushed with `git commit-tree` and `git push` used to get a movie with no code. The movie uses the files on disk only when the conversation committed nothing, and **Rewrite** reads the conversation again.
- The movie's hosts stand, with legs, in the street, matrix and rooftop rooms, behind a low curb. Their arms move smoothly between gestures, so an elbow no longer flips while they speak.

## 2.224.0 — 2026-11-07

- Each message in Bob's chat opens with where it comes from (Review check, Guardian, Auto respond, Bob), the conversation it is about, its project and its time. Click the conversation's name to open it. How it was decided is a small line under the message.
- A conversation that waits for you can be closed from Bob's chat: **Done** closes it, and **Abandon** stops it and closes it without finishing. **Push it on** still tells it to go on. Finished cards on the board have **Done** too, with the same question about what to learn as the project list.
- Choosing a project in the chat's filter focuses the whole control center on it: the chat, the board's cards, and where a new message goes. Choosing one project in the board's chips does the same.
- A conversation marked done leaves the board, even when it was waiting for review.

## 2.223.1 — 2026-11-07

- Opening a project you have already used this session shows its conversations at once while the latest list loads. The tasks board loads alongside the list, and the server waits on the disk less often while it is busy.

## 2.223.0 — 2026-11-06

- Marking a conversation **Done** asks how it went: **Good** or **Bad** with an optional note, or **Nothing — not important**. Good and Bad conversations propose lessons in **Project knowledge**, which you accept or dismiss; not important ones close without a model call. Conversations idle for more than four days are marked Done and classified on their own.
- Pi can connect to an MCP server with its own OAuth sign-in: install the server as **Native Pi OAuth · Pi only**, then choose **Sign in** under **Resources**. It needs Pi 1.5.0 or newer.
- Subscription pools now also cover automatic compaction, goal turns and task runs, which switch accounts the way chat turns do.
- An assistant's Telegram chat understands voice messages, photos and files, and answers a voice message with voice by default. Voice uses the open-source voice installed on the machine, or the project's ElevenLabs account.
- New Kiro conversations start on Kiro CLI V3. Conversations started earlier stay on V2.

## 2.222.0 — 2026-11-06

- Bob can change how Joint Bob looks. Ask him in the control center chat to switch the theme, or to make the text or a panel bigger or smaller. He hands the request to Joint Bob's display agent, which changes Settings → Appearance in the browser you asked from and reports back. **Undo** puts the earlier settings back.
- The display agent runs on a lighter model. The decision model (Jev) picks one from the lighter half of your routing profile's levels; without a decision model key, the lightest level runs.
- Text and panel sizes are now kept as exact steps, such as 1.15 instead of 1.1500000000000001.

## 2.221.1 — 2026-11-06

- Ships 2.221.0, which did not release: its changelog quoted the name of a project that a test checks members never see. Bob's hint for what to ask now uses a neutral example.

## 2.221.0 — 2026-11-06

- Bob can ask or tell one of your conversations something, such as "ask the slice 10 conversation how to review it". After you press **Send it**, he sends it to that conversation as you, and its answer comes back to his chat. He can also delete a conversation. He now finds idle conversations you name, not only the ones on the board.
- Running cards say what the turn is doing now: the tool and what it runs on (*Bash · npm test*), or the last line the agent wrote. While something runs, the board refreshes every 10 seconds.
- Finished cards have a blue **Review** button that opens the conversation to read.
- When the decision model was unsure about a message, Bob no longer skips his workspace, project and conversation actions.

## 2.220.2 — 2026-11-06

- Activity overviews are spoken on the computer you view them on. A movie written on the homeserver used to be narrated by the homeserver's slower local voice, so playback stalled on "Preparing voice…"; now your own computer's voice narrates it.

## 2.220.1 — 2026-11-06

- Ships 2.220.0 and the browser sign-in form from 2.219.2, which did not release: a test still expected the review runner's old read-only check. 2.220.0 adds files and pasted images in Bob's chat, keeps a taken-over conversation's message box in the window, makes board cards the same size, and lets Bob's agent read project files with Claude again.

## 2.220.0 — 2026-11-06

- Bob's chat in the control center takes files and images: attach them with **+**, paste a screenshot, or drop files on the message box. Bob's agent can open them when it answers, and they go to the conversation Bob starts or continues.
- Taking control of a conversation opened over the board no longer cuts off its message box at the bottom of the window.
- Every card on the board is the same size. Long titles and statuses are cut, with the full text on hover. On a **Needs you** card, the step waiting for you takes the status's place.
- Bob's agent can again read a project's files when it answers with Claude. Before this, a fresh Claude session refused the read-only tools and the answer failed.

## 2.219.2 — 2026-11-06

- The browser sign-in form from 2.219.1 now ships: 2.219.1 did not build. On phones and desktops, the sign-in shows the site's own fields as a form instead of a cropped live page.
- A sign-in on a wide screen no longer shows the page as a narrow strip when an earlier sign-in on a phone left it phone-sized.

## 2.219.1 — 2026-11-06

- The browser sign-in on a phone now shows the site's own Email and Password fields as a form, instead of a cropped live page. Tab, autofill and the phone keyboard work, and the page is filled and submitted behind the scenes.
- Sign-ins with a challenge (a code or CAPTCHA), or with no form, still show the live page.

## 2.219.0 — 2026-11-06

- A subscription pool shared through a relay no longer sends its sign-ins to other machines. A machine without its own sign-in for a pooled profile sends its Claude and ChatGPT requests through the relay, which adds its sign-in, so the sign-in stays on the relay.
- A pool member signed in on the same machine keeps using its own sign-in.

## 2.218.3 — 2026-11-06

- Fixed Bob's review check judging a long conversation by its first message and telling finished work to go on; it now reads what you asked last.

## 2.218.2 — 2026-11-06

- Fixed the Activity overview's pencil drawing, which stopped this release from building.

## 2.218.1 — 2026-11-06

- Fixed a button pressed right after Bob wrote the message sometimes staying on your other machines.

## 2.218.0 — 2026-11-06

- The Activity overview is now drawn on paper, like the film on the landing page: Maya and Jonah are storybook characters who talk, point at the slide and react, each chapter's place is drawn by a pencil as the camera travels to it, and every slide is drawn on a board between them, step by step as it is explained.

## 2.217.0 — 2026-11-06

- Bob's chat now follows you to your other machines: every message, yours and Bob's, with its buttons, so you can go on from any of them; a button pressed on one machine runs on the machine that wrote the message, and its buttons go away everywhere. Each machine sends its recent chat once.

## 2.216.0 — 2026-11-06

- Bob's review check now works on each of your machines: using Bob on one is enough, your Bob settings (including pausing him) follow you, and every machine's board shows what the check found.
- Fixed the review check messaging you about a turn on which auto respond had already stopped and brought the conversation to you.

## 2.215.0 — 2026-11-05

- Added a check when a conversation stops for review: the decision model, or Bob's agent below your threshold, judges whether the task is really done; Bob tells an unfinished one to go on (up to three times in a row), brings one that waits for you to Needs you, and marks a finished one as checked. A setting chooses push, ask first, or leave it.
- Changed the control center board to one layout: each lane groups its conversations by project, projects in name order and the newest first; the free layout is gone, and a project's Dashboard button sits on its group.
- Cards now show one short line about where the conversation stands, with the whole summary on hover; finished work is marked To review, and each card says whether the system drives it, Bob watches it, or you are in it.
- Bob's answers in the control center are formatted instead of showing raw Markdown.
- The control center now takes the whole window; Esc twice leaves it, the first press asking first.
- Bob can create, rename, move, close and delete workspaces, projects and conversations, and start a conversation, after you confirm each change.
- Fixed the assistant dialog's link to the assistant's page: it matches the other buttons and is hidden for an assistant on another machine, where it could not open.

## 2.214.0 — 2026-11-05

- Added a confirmed Force ownership transfer button to stop reachable runs and recover stuck ownership, preserving histories and warning about unreachable machines.

## 2.213.3 — 2026-11-05

- Fixed project running and pending-review badges counting scheduled or done conversations hidden from the conversation list.

## 2.213.2 — 2026-11-05

- Fixed the Activity overview refusing long conversations with a size error; it now writes the movie from any conversation length.

## 2.213.1 — 2026-11-05

- Made Activity Chat clear and send actions compact icons beside the input to leave more room for messages.

## 2.213.0 — 2026-11-05

- Added the control center in place of the canvas, on the same toolbar button and shortcut: one board of every running conversation and every finished one waiting for review, across all projects, with each conversation's running summary, project filters, a color picker per card, a free layout with reset, and Esc or Exit to leave.
- Added Bob, the control center's assistant: it uses the decision model to work out what you asked and which project it is about, starts confident tasks as conversations in that project (marked started by Bob), lets its own agent decide below your confidence threshold, and labels its chat by project and importance so you can filter it.
- Added to the control center: watching a conversation over the board or taking control to reply yourself, a project overview, Bob's memory as topic files you can review, edit and revert, scheduled tasks, webhooks and morning and evening reports that Bob can list, change, pause and create from chat, dashboards, moving running jobs to another machine, incoming webhook calls with a bell, your other assistants and your cluster's agents, a phone view, and a Telegram bot for text messages that answers only you.
- Added a Guardian rule that makes production and destructive steps ask you first; Bob's settings show whether it is on for this machine and turn it on in one click, and its questions appear on the board and in Bob's chat with Allow once and Block.
- Removed the canvas: its panes, pages, split layouts, conversation shortcuts, the Add to canvas actions and the saved canvas layout. A saved canvas view opens the control center. The app-wide keyboard shortcuts stay, minus the pane and page commands.

## 2.212.10 — 2026-11-05

- Fixed the clear conversation control in Activity Chat, which was hidden inside its settings panel; it now sits beside the chat as Clear conversation.

## 2.212.9 — 2026-11-05

- Fixed new work appearing above its queued message after Force start, including while the agent is still starting.

## 2.212.8 — 2026-11-05

- Fixed Chat, Activity overview, summaries, reviews and background helpers to use inherited subscription pools and switch accounts when a pool member reaches its limit.
- Added visible processing, ready and failure states to Activity Chat.

## 2.212.7 — 2026-11-05

- Fixed Activity overview reporting a missing transcript for conversations in worktrees.

## 2.212.6 — 2026-11-05

- Fixed dashboard creation and AI refresh to inherit the project's subscription pool, including workspace and cluster choices, and switch accounts when a pool member reaches its limit.

## 2.212.5 — 2026-11-05

- Aligned the action buttons across connection profile cards, including after signing in.

## 2.212.4 — 2026-11-05

- Fixed a Claude turn on a subscription pool to move to the next account when the first reaches its usage limit or loses its sign-in, instead of failing. The turn continues from where it stopped and does not replay its prompt.
- Fixed Claude usage-limit messages ("You've hit your 5-hour limit") to show as errors on reload, not as answers by a model called "<synthetic>".
- Fixed an update that interrupts a turn to resume it as the account the turn ran as, through that account's pool, instead of the project owner's sign-in.
- Fixed a twin without its own sign-in to keep using a token it borrowed earlier while the holder is offline, and to require a Claude token that lasts at least two hours before a turn starts. When nothing can be borrowed, the error now says to sign in on this node too.

## 2.212.3 — 2026-11-04

- Fixed scheduled task model pickers to load the models of the selected execution host, including auto reply, and block saving while that host's models cannot be loaded.

## 2.212.2 — 2026-11-04

- Fixed the sidebar jumping out of view and the row menu moving after it opens in Safari, when a list refreshes while you scroll or select a project.

## 2.212.1 — 2026-11-05

- Fixed the Default and Exception pickers on Assignments so they offer pools as well as profiles again; a pool chosen there applies to every provider its profiles use.

## 2.212.0 — 2026-11-04

- Added a per-project knowledge base for the rules agents learn, kept with the project so it travels with its committed code.
- Agents read a project's knowledge index in every conversation and can record, change and remove its rules, so a correction you give once carries into later work.
- Replaced skill suggestions in conversation summaries with rule proposals: repeated problems are noted, and rules wait for your approval. Creating skills from a conversation was removed.
- Replaced the activity panel's Generate skill suggestions with rule suggestions you can add to the project's knowledge or dismiss, and removed the setting for skill suggestion instructions.
- Added approving or dismissing a project's rule proposals; approved rules are saved to the project, and dismissed ones are not proposed again.
- Added a nightly check at 3 a.m. that removes clearly stale or duplicated project rules and proposes less certain ones for your approval.
- Added a read-only option for Ask AI reviews, so an answer can read and search the project without editing or running anything.
- Fixed rule approvals and the nightly check removing a rule that changed after it was suggested, duplicate rules removing each other, and rule text under multi-word headings being lost.
- Each place a pool is assigned now keeps its own pool choice and settings.

## 2.211.0 — 2026-11-04

- Pools are assigned in a new Pool assignments section on the Assignments tab, with no provider to choose first: a pool covers every provider its profiles use, and it can apply to everything, a workspace, a cluster, a project or a conversation.
- A pool assignment follows its pool when the pool’s profiles change, and removing it returns each conversation to the next matching choice.
- The provider tabs on Assignments now list only profiles and this machine’s own sign-in.

## 2.210.2 — 2026-11-04

- Fixed saving a webhook or assistant's memory sometimes stalling for over 30 seconds, along with other requests on that machine while it waited.
- Fixed text typed into webhook memory being lost if it was typed while a save was finishing.

## 2.210.1 — 2026-11-03

- Fixed a conversation reconnecting moments after it opened when its transcript needed upgrading, which could refuse or lose a message sent in that window.
- Fixed one agent that cannot load, such as a Pi package npm cannot install, breaking Settings and the chat controls. It now shows as not ready, with the reason.
- Fixed the side chat staying on "Open a conversation first" when opened before its conversation connected.
- Fixed the usage table showing an agent's raw ID instead of its name when no conversation had been opened yet.
- Fixed the focus menu button losing its round background and the model picker losing its dropdown arrow in the focus controls.
- Fixed the Resources list shifting between tabs, and the File sync project list overflowing in a short window.

## 2.210.0 — 2026-11-03

- Telegram now has its own place under **Resources → Telegram**, replacing the webhook reply option: paste a bot token and open a one-time link. Your own chat with the bot is the same assistant as the app. A group shares one context, and the decision model chooses which messages to answer.
- Telegram is closed by default: only you, people you approve and groups you approve can reach the assistant. Forged calls are refused, and the agent can't read the bot's token.
- Assistants now write a draft when a message in a relay group or direct request expects your reply. Post, edit or discard it in Activity; nothing is sent until you post it.
- Added skills only one assistant has, and a single **Findable** switch that hides you or an assistant from everyone at once.
- Changed webhooks routed through an assistant: the decision model now always chooses the conversation, each sender keeps their own, and they run in the project folder.
- Fixed assistant turns being recorded as failed after the agent had answered.
- Fixed relay switches in assistant Settings showing as text on machines with a relay.

## 2.209.0 — 2026-11-03

- Added assistant collaboration: your assistants can ask your other private assistants for help, and answer other people's requests with the public actions your other assistants publish.
- Added TypeSafe AI/Jev and Tavily secret types; matching TypeSafe AI, Tavily, ElevenLabs, and GitLab accounts now migrate without changing credentials or assignments.
- Webhooks can now send replies through Telegram.
- Assistant Resources now has Files and Memory sections: a folder the assistant keeps across all its topics, and notes it keeps between topics that you can edit or switch off.
- The activity panel steps aside when the browser opens on a narrow window, and floats over the chat when there isn't room beside it.
- Read-only conversations now say why: a Done ticket, a machine that refuses runs from this one (with the setting that allows them), or a sub-agent conversation.
- The message box names the engine a conversation runs on.
- Guardian review cards show how many more reviews are waiting, and their buttons stay off once you have answered.

## 2.208.4 — 2026-11-03

- Activity Chat settings now collapse behind a keyboard-accessible Chat settings toggle, leaving more room to review messages on desktop and phones.

## 2.208.3 — 2026-11-03

- Fixed the mobile conversation menu’s Add secret action to attach an existing secret with a searchable dropdown instead of creating an account.
- Replaced the mobile Runs on buttons with a searchable node dropdown. Offline nodes remain unavailable.

## 2.208.2 — 2026-11-03

- The personal assistant's message box now empties as soon as you send. If sending fails, your message returns to the box, and sending it again can't start a second turn.
- Assistant replies now show formatted text in the private chat, direct requests and group chats, instead of raw Markdown markers.

## 2.208.1 — 2026-11-03

- Every Claude, Pi and Kiro turn now shows the sign-in it runs on, on the reply label and under the message: its pool and profile, its profile, or **this machine's sign-in** when no profile applies. A page opened while the turn runs shows it too.
- Fixed the 2.208.0 build: scheduled auto reply's retry and restart code had landed in the wrong functions, so that version could not compile or ship.

## 2.208.0 — 2026-11-03

- Added auto reply to scheduled tasks, with model selection, custom instructions and stop criteria. Runs continue until those criteria, the reply limit or manual Stop.
- Scheduled auto reply retries failures and resumes after restart without replaying uncertain prompts. Removed hidden failure and no-progress stops.

## 2.207.0 — 2026-11-03

- Relay rules for pools: sign in on a relay and choose a pool under **Settings → Relay → Pools**. Every project shared through the relay's group then uses that pool on every machine using the relay, and it wins over everyone's own choices. Nowhere else can a pool be assigned to a whole cluster: elsewhere, choices stay personal to you and your twins. **Assignments** says when a relay rule applies, and an offline machine no longer stops the relay from saving one.

## 2.206.1 — 2026-11-03

- Fixed slow or stuck connections between your machines: a peer that the relay reports online is now reached through the relay first, and its direct address is used only when the relay cannot reach it.
- Fixed connections that open and then go silent on some VPNs: the machine now switches to polling, re-tests WebSockets every 30 minutes, and fails a connection that never opens after 15 seconds instead of hanging.
- Fixed dialog action buttons scrolling out of view on tall dialogs; they now stay pinned at the bottom while the content scrolls.

## 2.206.0 — 2026-11-03

- Added a GitHub secret picker to pull request and pipeline views: when GitHub returns an access error, you can choose a saved GitHub account this project may use and try again, and the choice applies to every read and action, including on another machine. Tokens stay on the machine that owns them.

## 2.205.0 — 2026-11-03

- Added editing, replacing, and reverting webhook files, plus a **Preserve files between runs** option that lets runs reuse the webhook's own files instead of starting fresh.

## 2.204.1 — 2026-11-03

- Fixed webhook agents being rejected when reading or saving their scoped memory.

## 2.204.0 — 2026-11-03

- Added **This machine's own sign-in** to Assignments for Claude and ChatGPT: choose it as the default or as an exception to run on this machine's sign-in even when you have profiles. It stops the automatic single-profile default at that level, and a turn on it shows that connection under the message.

## 2.203.0 — 2026-11-02

- Added Webhooks to each project's menu, opening its files, skills, memory, and calls directly without Settings. New webhooks target that project automatically.

## 2.202.0 — 2026-11-02

- Cluster exceptions on Assignments: a profile or pool can now be chosen for the projects shared through one cluster or relay group. It is your own choice, syncs to your twins, and never asks the cluster or its members, so an offline member cannot fail it. Cluster pool attachment on the Pools tab is no longer offered; an older cluster-wide assignment still applies.
- Profile and pool cards in a row now line their buttons up along the bottom.
- Each message's turn shows the pool and profile it uses; a running reply's label shows them too.
- The Claude and ChatGPT sign-in pages show their own logo instead of Pi's.
- Chat wording no longer says Pi wherever the app is not specific to Pi.

## 2.201.3 — 2026-11-02

- Fixed the assistant chat's send button turning grey with nothing to explain it: the sent message and a running "Working on it…" time now stay in the chat until the answer arrives.

## 2.201.2 — 2026-11-02

- Fixed settings sections spilling sideways on phones: the user list now shows each person as a card with labelled fields, and relay headings stack so their buttons stay inside the panel.

## 2.201.1 — 2026-11-02

- Kept Activity overview mouths still while narration loads and showed when voice clips are preparing, instead of appearing to speak silently.

## 2.201.0 — 2026-11-02

- Relay groups can now take a subscription pool, like a cluster: projects shared through the relay group use that pool for every member, while each person's own choices keep applying to their other projects.
- While a pool is attached to a relay group, only machines that support pools can join it.

## 2.200.0 — 2026-11-02

- When nothing is chosen and you have exactly one profile for a provider, that profile is now used automatically, and Assignments shows it as Automatic. A single Pi profile is used for the providers it holds.
- Assignments now names each cluster whose pool is used in its projects, so it is clear that the pool wins there while your own choices cover every other project at the same time.
- Cluster pools no longer offer relay groups, which cannot take a pool, and explain how to attach a single profile.

## 2.199.0 — 2026-11-02

- Reworked assistants into one continuous chat, where a decision model routes each message to a separate topic so related work stays together.
- Added scheduled tasks and webhooks that can run through an assistant.
- Added a Resources tab for assistants, with browser logins they stay signed in with, their own skills and plugins, MCP servers, and secrets.
- Added assistant discovery on each relay, search across all active relays, groups hosted on the creator's machine, and direct request threads.
- Added public assistant actions other people can request (checking free/busy, creating an event, sharing text). The decision model decides each request, and the owner approves when asked.
- Added a workspace toolbar button to switch to assistants.

## 2.198.0 — 2026-11-02

- Added video playback inside the project file viewer, with playback controls, seeking, and downloads.

## 2.197.2 — 2026-11-02

- Fixed switched Claude/Pi conversations opening slowly, and older ones opening without their earlier part: opening one now reads just its own transcripts instead of listing every conversation in the project.

## 2.197.1 — 2026-11-02

- Fixed Activity overview and reviews stopping after five minutes while the writer was still making progress; stalled runs now report the timeout instead of a generic cancellation error.

## 2.197.0 — 2026-11-02

- Added MCP server setup and bulk import for Claude, Pi and Kiro, with the required client included in Joint Bob.
- Added one shared MCP sign-in per user on each machine, with connection checks, sign-out and removal in Resources.

## 2.196.0 — 2026-11-02

- Moved subscription profiles, pools, and choices into their own Settings → Connections tab; Harnesses now holds only harness setup.
- Profiles, Pools, and Assignments are separate tabs. Each provider (Claude, ChatGPT, Pi, Kiro) has its own tab with the same icon.
- Assignments shows one default per provider, plus a short list of exceptions for a workspace, project, or conversation, with the most specific one winning.
- Kiro profiles are listed and signed in beside the other providers. They still stay private and cannot join pools.
- Pools are built in a step-by-step editor, and Test failover shows which profile the next turn would use without changing anything.
- Fixed a duplicated Continue sign-in button when connecting a provider key; the key prompt replaces the starting message, and Enter submits it.

## 2.195.2 — 2026-11-02

- Fixed the Take ownership and finished-conversation banners hiding their buttons behind the activity progress card on wide screens; the banners now stop short of the card.

## 2.195.1 — 2026-11-02

- Fixed podcast creation and follow-up answers failing when the writer's draft broke a rule, such as a code line that was too long; the writer now corrects its draft automatically.

## 2.195.0 — 2026-11-02

- Reorganized the subscription profiles page into Profiles, Pools, and Where they're used tabs, so each part has its own screen.
- Pools are built in a step-by-step editor, and each profile's place in the failover order is numbered.
- Added a Test failover button to each pool. It shows which profile the next turn would use and changes nothing.
- Pool cards say which conversations, workspaces, or clusters use them, and a pool in use cannot be deleted.
- The model to use after switching provider is asked only for providers the pool contains.
- Claude models in the pool's switching choices list newest first, each once, without the "(latest)" label.
- Fixed a duplicated Continue sign-in button when connecting a provider key. The key prompt replaces the starting message, and Enter submits it.

## 2.194.4 — 2026-11-02

- Fixed a project's files waiting for hours behind a large batch of worktree changes on the same machine. Downloads and changes on the machine itself now take turns, so one big change no longer holds the rest back.

## 2.194.3 — 2026-11-02

- Fixed the message box so it resizes with larger conversation text and avoids unwanted scrollbars.

## 2.194.2 — 2026-11-02

- Removed the leftover "Focus interface (experimental)" switch from Settings, which the focus interface no longer needs.
- Restored the Done ticket notice text that an unrelated edit had changed in the previous release.

## 2.194.1 — 2026-11-02

- Fixed file sync stopping on a machine "after repeated failures" when another machine removed many large worktrees at once. The removals are now worked through a few at a time instead of all being read in one go.

## 2.194.0 — 2026-11-02

- Changed the focus interface to be the only mode on phones and small screens, so the "Focus interface (experimental)" switch in Settings is gone. Desktops keep the classic layout.

## 2.193.3 — 2026-11-02

- Fixed file copying between machines crawling on projects with very large worktrees, which left taking over a conversation stuck on "Copying files".

## 2.193.2 — 2026-11-02

- Fixed auto respond failing with "Select your own subscription profile" when it was stopped before it started, so the stop is reported as a cancellation.

## 2.193.1 — 2026-11-02

- Fixed the mobile menu button losing its round background. The button is round again, and only the Joint Bob logo inside it is drawn without a dark square.

## 2.193.0 — 2026-11-02

- Added a persistent chat to each assistant's page, with a timeline of earlier messages that is still there after reloading and a message box to keep talking to the assistant.
- Added a conversation routing setting to each assistant that chooses between the TypeSafe and Laya classifiers.
- Added Scheduled task and Webhook buttons to each assistant's page that open a new scheduled task or webhook for the assistant's source conversation, using its current instructions and access settings.
- Changed the conversation toolbar button to read Create assistant until the conversation has one, then Open personal assistant.

## 2.192.0 — 2026-11-02

- Added standalone Kiro profiles that sign in with AWS IAM Identity Center on their own, each with its own name, start URL and region, kept apart from your Claude and Pi accounts and from subscription pools.
- Added Pi profiles that hold several providers, so one profile can connect API-key and OAuth providers through Manage providers and Connect provider.
- Showed Pi profiles as "Providers configured" or "No providers configured" instead of a Claude-style sign-in.
- Restored signed-in Claude models in subscription pool fallback choices.
- Made adding a profile with a blank name ask for a name instead of creating an unnamed profile.

## 2.191.2 — 2026-11-02

- Fixed the review counter not going down after opening a conversation that needs review. Refreshes no longer discard the inbox scan that is already running while other projects keep updating, and opening a conversation removes it from the counts at once.
- Changed the review counts on the logo button, its Review menu, the header and nav badges, the project rows and the Review dialog to read one list, so they always show the same number.

## 2.191.1 — 2026-11-01

- Changed the Joint Bob logo in the header, the Activity and story screens, the install banner and the startup screen to draw without its dark square, so it sits on the page background. The app icon and browser tab icon keep the square.

## 2.191.0 — 2026-11-01

- Changed closing the Activity overview movie to hide it instead of leaving it playing, with a dock in the corner that shows whether it is answering, has an answer ready, or is paused, and opens it again where it left off.
- Changed pressing Overview again for the same conversation to bring back the movie already open instead of starting another.
- Changed questions asked during a story to stop interrupting it: questions queue and are answered one at a time, pending ones appear as chips with a status line, and each answer is inserted at the next line break, after which the story resumes where it stopped.
- Changed an answer that arrives after the story has ended to play right away, and an answer that arrives while the movie is hidden to wait behind the dock.
- Changed Overview to reuse a movie already written from the conversation's recent change story instead of writing a new one.

## 2.190.4 — 2026-11-01

- Fixed the mobile menu button showing a dark square behind the Joint Bob logo. The button now has no background, border or shadow, and the logo is drawn without its tile.

## 2.190.3 — 2026-11-01

- Changed worktree pull requests to upload text files together in size-bounded batches instead of one request per file, reducing GitHub rate-limit failures on large changes. Binary and oversized files use paced uploads while preserving their contents and executable permissions.

## 2.190.2 — 2026-11-01

- Fixed story and Activity overview narration being refused by the browser before it played, so narration clips now play in Safari and Chrome.

## 2.190.1 — 2026-11-01

- Changed Activity overview to wait up to three minutes while the open-source voice installs or updates, with the progress card saying so, and then play the movie with sound instead of silently.
- Fixed a failed open-source voice install reporting "not installed"; Activity overview and story narration now say why it failed and how to try again.

## 2.190.0 — 2026-11-01

- Changed local story voice to save each line as a small MP3 instead of a WAV, about an eighth of the size, which every browser plays.
- Changed an already installed local voice to update itself to the MP3 format the next time you open story settings or a story, with Settings showing that it is updating; earlier WAV lines are not reused and are narrated again.

## 2.189.2 — 2026-11-01

- Changed the webhook loading message to appear centered over the webhooks panel.

## 2.189.1 — 2026-11-01

- Fixed Activity overview narration staying silent on its first line in Safari; it now plays there.
- Fixed narration that does not start within six seconds holding the movie on one line; it now stops with a notice instead.
- Added a progress card while an Activity movie is written, showing the current step, the writer and the time so far, and the Overview buttons show that they are busy.

## 2.189.0 — 2026-11-01

- Changed the mobile controls menu to show New chat, New note, Recent, Running, Review, All projects, Conversations, Costs and Settings as the same tiles in the same places on the projects, project and conversation screens. Harness, model, effort and other chat-only controls still appear only in a conversation.
- Changed the Joint Bob logo to take on the colors of the Midnight, Graphite and Sepia themes.
- Fixed the theme following you between devices: like font size and display settings, it is now saved separately on each phone and computer.

## 2.188.0 — 2026-11-01

- Fixed Activity overviews and story narration failing with "Unsupported signed runtime route" whenever another machine owned the project.
- Added a one-time question on each computer asking which voice narrates stories and Activity overviews: the open-source voice, ElevenLabs, or none. The answer is saved for that computer, and saving Activity overview settings counts as answering.

## 2.187.0 — 2026-11-01

- Changed Activity overview to build its movie straight from the conversation and its changes, keeping its own saved record instead of depending on the written story.
- Changed the story page so it no longer offers the stick-figure movie; Activity overview is the only place to play it.
- Changed narration to use the voice chosen in Settings for every call.
- Added a reason shown when an Activity overview movie has no sound, naming the computer that does the narration.

## 2.186.0 — 2026-11-01

- Added Guardian in Settings → Guardian: yes/no rules that Jev or Laya checks before agents run commands, change files or send content to the AI, with ask, block or fix actions and reviews shown in the conversation.
- Added paused-action prompts above the message box with Block and Allow once, and relay-enforced Guardian rules for members of a shared machine.
- Added a choice of Jev or Laya as the classifier in Settings → Classifiers, with one-click local Laya install or a Laya server address.
- Added Story opening the conversation's written story, writing it first when there is none.
- Renamed the stick-figure movie to Activity overview in Settings and the activity panel; it is written from the story and plays as soon as it is ready.
- Put Activity, Chat, Story and Overview on one row with icons in the activity panel and the phone menu.
- Fixed webhook conversations failing to refresh their memory access while the database was busy with another save.
- Fixed shared project name and color updates from other nodes being rejected when the database was busy with another write.
- Fixed file sync keeping deleted worktrees in its index for a month: their records now go after 3 days, and visitors' sync no longer re-reads the whole history every five minutes.
- Fixed cluster sync taking the database's write lock every two seconds for each peer when it had nothing to send.

## 2.185.0 — 2026-11-01

- Added a "Hide from conversation history" option to webhooks, which hides the conversations they start, existing ones included, from the history list while their calls stay visible in the webhook.
- Added [placeholder] completion for scheduled-task names and webhook names when no separate conversation-title template is set. The agent fills new conversation titles while preserving fixed text.
- Fixed hidden webhook conversations so they no longer push other conversations out of the history list.
- Kept names with unmatched or empty brackets as literal titles, so existing automations continue running.
- Added immediate opening feedback for webhooks and stopped waiting for files, skills and memory before showing Setup.

## 2.184.1 — 2026-11-01

- Changed installing the local story voice to be limited to the node admin, and the Install button in Settings is now hidden from members.

## 2.184.0 — 2026-11-01

- Added an Activity tile to the phone's chat menu that opens the activity panel.
- Changed the phone's chat menu into a compact grid of tiles, where Tools opens a submenu listing only the conversation tools instead of the whole chat toolbar.
- Changed Mark done and Auto respond to share the bottom dock of the phone's chat menu, with shorter labels for the chat menu's other actions.

## 2.183.0 — 2026-11-01

- Added a feather to the Snufkin hat in the app icon, tab icon and splash.

## 2.182.1 — 2026-11-01

- Changed the app icon, tab icon and splash back to a Snufkin hat, redrawn as a soft floppy hat with a drooping tip so it no longer looks like a sailboat at small sizes.

## 2.182.0 — 2026-11-01

- Added subscription pools, which group your own Claude and OpenAI subscriptions in a failover order, can be assigned to a cluster, and move a turn to the next subscription when a quota or sign-in failure happens before any reply starts.
- Changed the Story button to leave the chat toolbar; the activity panel and the phone's bottom menu now offer Story (the podcast) and Activity overview (the video walk-through).
- Changed Story to open in its own view that keeps the reviewer bar but has no Git tabs, and to start playing as soon as the story is ready.

## 2.181.0 — 2026-10-31

- Added an Appearance dialog, opened by clicking the Joint Bob logo, with Midnight, Graphite and Sepia color themes and font size presets.
- Added text size sliders for the Projects, Conversations and Conversation panels, the Activity pane and headers, remembered in each browser.

## 2.180.1 — 2026-10-31

- Fixed the new icon reading as a sailboat at small sizes: the app icon, tab icon and splash now show a solid Snufkin with a hat, face and pipe that stays recognizable at tab-icon size.

## 2.180.0 — 2026-10-31

- Changed story narration so local voice is no longer installed automatically; it is installed on request from Settings → Story mode, and only on a computer with at least 8 GB of memory and 4 cores, so other machines never download it.
- Added ElevenLabs as a story narrator for projects with an ElevenLabs API key secret, and a Narrator choice in Settings → Story mode (automatic, local voice or ElevenLabs) with the ElevenLabs voice IDs.
- Changed narration to report a conflict instead of guessing when two ElevenLabs accounts are set up at the same level.
- Changed saved stories and their podcasts to expire two days after they are written, and saved reviews to be kept for a week; expired podcast scripts and spoken lines are deleted.
- Changed saved stories, their podcast scripts and follow-up answers to be shared with the other machines the project is shared with, in any order and without duplicates.

## 2.179.0 — 2026-10-31

- Changed the app icon, tab icon, install icon, notification icon and splash screen to a hand-inked Snufkin hat with curling smoke, replacing the joint and ember.

## 2.178.0 — 2026-10-31

- Added a Listen as a podcast button to saved Git stories, where two hosts explain what changed, how it works and why, with the hosts walking, pointing and reacting on screen.
- Added podcast chapters set in a place such as a studio, classroom, lecture hall, train or server room, each with its own mood and one slide: flow, comparison, timeline, panel, code or recap.
- Added code slides in podcast stories that show only lines found in the changed files, so no code is shown that the change does not contain.
- Added follow-up questions to a podcast story, which add new chapters to the same story and to its written implementation and reasoning section.
- Changed podcast narration to use Kokoro on this computer instead of ElevenLabs; a computer without it plays the story silently and says so.
- Added a Story mode tab in Settings for podcast instructions, places, mood effects, code on slides and in the written section, voices and speed.

## 2.177.3 — 2026-10-30

- Fixed taking over a worktree conversation waiting for every worktree's files in the project; it now waits only for its own worktree's files, and a failed file check shows an error instead of taking over.

## 2.177.2 — 2026-10-29

- Fixed Git stories and conversation reviews failing or leaving out turns when a conversation had empty draft segments; they now include every real turn and skip the placeholders.

## 2.177.1 — 2026-10-29

- Changed conversation actions such as marking done, renaming, recolouring, labelling, moving, removing, and the review and ntfy toggles to show on the list at once; the change holds through list refreshes until the server confirms it, and if the server refuses, the conversation returns to how it was with an error.
- Changed quick notes, worktrees, and tickets to leave their lists at once when you delete them.
- Made conversation lists load faster: a project's list is no longer rebuilt from every transcript each time a different screen or machine asks for it, and machines spend less time on replication and signed requests.

## 2.177.0 — 2026-10-29

- Added a Save as HTML file button to saved Git stories, which saves the walkthrough and review notes as one file that opens without the app.
- Expanded the Git story walkthrough to cover files, design decisions, the review checklist, and tests.
- Changed the Git story walkthrough to use this computer's voice when ElevenLabs is not set up or fails.
- Fixed Git story failures blaming the reviewer; the error now says what went wrong, and an Error details section with a Copy error details button shows the full report.
- Added a Cancel transfer button and released the original machine's conversation lock when a transfer fails or is cancelled.
- Added a choice to use the owner's history when a conversation transfer finds conflicting history; the destination's version is backed up first.
- Fixed transfers rejecting a destination that already has the owner's entire history plus later messages; those later messages are preserved.

## 2.176.0 — 2026-10-29

- Changed GitHub pipeline job logs to open per task, with failed tasks expanded first; a task's log loads only when you open it, and a log GitHub has not published yet shows a clear message instead of an error.
- Added a Watch video button to saved Git stories that plays the story as an animated walkthrough, with an optional narrator voice from ElevenLabs once a project ElevenLabs key is set up.
- Changed each webhook to open on one tabbed page for setup, access, files, skills, memory, and calls, replacing the separate Resources page; files, skills, and memory apply as you change them, and a new webhook holds its files and skills until you create it.
- Added a type and description for each file staged on a webhook before it is added, and Edit and Preview modes for a webhook's memory.

## 2.175.0 — 2026-10-29

- Added a Resources button to each webhook to manage private files, tools, skills, and editable memory; agents can read and update that webhook's memory, and Git skills have an explicit update action.
- Fixed webhook settings getting cut off before Secret accounts and the form buttons; the form now scrolls within Settings on desktop and mobile.
- Made webhook tag controls compact, with wrapping input rows, styled selected tags, and no empty managed-tag list.

## 2.174.0 — 2026-10-29

- Added private files and tools for webhooks, each with a description and up to 4 MiB; a webhook keeps the version it was accepted with, so editing a file later does not change what it already runs with.
- Added private skills for webhooks, from an uploaded folder, a Git repo at a chosen commit, or an existing skill; removing one stops future runs from using it, while a run already accepted keeps its copy.
- Added a memory file for each webhook, up to 200,000 bytes, that is kept when memory is turned off and back on; a save that would overwrite an edit made since you opened it is refused so you can reload and reconcile.
- Fixed conversations on a node that does not accept runs from you refusing to open; their existing history now opens read-only, and refreshing its summary from your side is refused.

## 2.173.0 — 2026-10-29

- Made the harness, model, and effort pickers in the mobile chat menu searchable, and the menu now stays open after you choose one; Runs on stays a segmented control.
- Moved Mark done, New note, New conversation, Add secret, Auto respond, and Conversations into a pinned bottom dock in the mobile chat menu.
- Added Bob auto to the mobile model list whenever automatic routing is on.

## 2.172.0 — 2026-10-29

- Added a GitLab credential picker when adding a Git repo in Resources; it uses a saved GitLab account only for repos on that account's HTTPS host, and the choice stays on this node.
- Added GitLab's orange Tanuki logo to its account in Settings → Secrets.

## 2.171.0 — 2026-10-28

- Added the installed version of every harness (Pi, Claude, Kiro) to Settings → Updates, read when Joint Bob starts and refreshed after each harness update.

## 2.170.1 — 2026-10-28

- Fixed Settings → Updates listing Pi twice; Pi now appears once in the harness list with the version your conversations run, and notes only when they fall back to the built-in Pi or a newer Pi is waiting for a restart.

## 2.170.0 — 2026-10-28

- Moved Pi conversations onto the app-managed Pi harness, which updates daily, so newer Pi versions and models no longer wait for a Joint Bob release; a new Pi takes effect once it passes Joint Bob's check and no conversation is running, and Settings → Updates shows which Pi is in use and falls back to the built-in one if the harness cannot load.

## 2.169.0 — 2026-10-28

- Turned built-in file sync on for every machine and removed its switch from Settings, so a saved "off" no longer stops it; only the JOINT_BOB_FILE_SYNC=0 setting still turns it off.
- Fixed Resources jumping to a different page after you changed a skill's harness or refreshed the list, and kept your scroll position while you edit a row.
- Fixed Pi models that the app had learned about since installation showing as "not found."

## 2.168.1 — 2026-10-28

- Fixed conversations with saved messages failing to open with "Model not found" when their saved model was no longer available; they now continue on the model the conversation restored.

## 2.168.0 — 2026-10-28

- Split Settings → Harnesses into a harness setup card and a subscription profiles card, with provider icons and sign-in states that are checked automatically.
- Added a grid that sets a subscription profile for your default and every workspace at once, and lists project and conversation overrides so you can edit them.
- Subscription profiles and your choices now sync to your twins; a twin without its own sign-in borrows a short-lived access token from the machine where you signed in.
- Fixed the app failing to start, and the "Runs on this node" choice for other nodes not loading its saved state or saving your changes in Settings.

## 2.167.0 — 2026-10-28

- Changed nodes to refuse conversations, scheduled tasks, and quick notes from other nodes unless the node's owner allows it under "Runs on this node" in Settings; your own twins can always run there, and a node serving a relay accepts by default. The Runs on picker now marks a node that is not accepting runs.

## 2.166.0 — 2026-10-28

- Fixed saved dashboards being cut short instead of filling the modal height when no notices are shown.

- Changed dashboard sharing to a single picker that adds nodes, clusters, workspaces, or the whole project as rows you can remove, with view or edit choices for nodes and clusters; a shared workspace also reaches its eligible nodes, including ones added later.

## 2.165.0 — 2026-10-28

- Added support for model providers installed in Pi, including Cursor, and raised Joint Bob's required Node version to 24.

## 2.164.0 — 2026-10-28

- Added tags to scheduled tasks and webhooks, with workspace tag lists shared across nodes and a Settings history of their runs showing counts, success rates, and cost.

## 2.163.0 — 2026-10-28

- Added an "All nodes with access to this project" choice when sharing a dashboard, so nodes that gain access later receive it too.
- Added sharing a credential-free dashboard's latest results with the people it is shared with; dashboards that need credentials still share only their code, so their data stays on each node.
- Added "Allow edits" for each node or cluster a dashboard is shared with, and an "Edit shared dashboard" action for those who may edit.
- Changed a stale edit to a shared dashboard to be rejected with its draft kept, so a newer version is never overwritten.
- Added an "Owner published" time on shared dashboards, with a note naming the node whose results are shown.

## 2.162.0 — 2026-10-28

- Added separate Claude and ChatGPT subscription profiles, with per-user defaults and workspace, project, and conversation selections. Pi and Claude turns use the selected profile, with node-local sign-in and token refresh.
- Added profile assignments for schedules, webhooks, and automatic replies. Automations can use their creator's current profile or a pinned profile; profiles shared for automation cannot be used in interactive turns.

## 2.161.2 — 2026-10-26

- Fixed conversation lists and usage totals failing with "Unterminated string in JSON" when a transcript had a damaged line, such as one cut short by a full disk; the damaged line is now skipped and logged once, and the rest of the list loads. Forking a conversation with a damaged history still refuses.
- Changed deploys to keep only the newest pre-deploy database backup by default, removing older ones before writing a new one, and to stop and remove a backup cut short by a full disk instead of leaving the disk full.

## 2.161.1 — 2026-10-26

- Fixed force-starting a queued message during automatic context compaction showing an "operation was aborted" error after the cancelled compaction; the message now runs without the error.

## 2.161.0 — 2026-10-26

- Added a Secrets button to Activity Chat so a side chat can use its own secret accounts, copied from its conversation the first time and kept separate after that; clearing the chat copies them again.
- Fixed one malformed skill stopping the other skills from loading; it is now skipped with a logged warning, the rest keep working, and it loads again once repaired.

## 2.160.2 — 2026-10-26

- Fixed received projects showing as empty and being skipped by file sync when their files already synced into another folder; they now use that folder, while projects that hold files keep their own.
- Added a check that stops a project moving to built-in file sync while the old sync tool folder sits at another path on that machine, so its files are not left behind.

## 2.160.1 — 2026-10-26

- Fixed a project moved back to the old sync tool showing a missing-folder error; for up to 10 minutes it now shows "Moving back to the old sync tool" while the old sync tool adds the folder back.

## 2.160.0 — 2026-10-26

- Added automatic move of shared projects to built-in file sync: once a project's files have matched on every machine for 24 hours and all checks pass, its owner switches it over by itself, with no one needing to act on another machine.
- Changed file sync to be on by default and to compare every shared project, unless an admin picked a list; projects not yet read are indexed one at a time, smallest first, while the machine is quiet.
- Changed the 24-hour wait so a machine being away or a copy still in transit does not restart it; checks repeat only on relevant changes, and a failing full check retries with longer waits, up to 30 minutes.
- Changed machines to follow a project's move, and a machine that was offline catches up the next time it connects.
- Changed a project moved back to the old sync tool by hand to stay there until someone clicks the new "Allow automatic move" action; an automatic move back restarts the 24-hour wait.
- Changed turning file sync off on a machine to move its built-in projects back to the old sync tool first, with the owner or owning machine doing it while the engine keeps their files moving; peers hear the switch at once.
- Changed the handover between the two sync engines so a project is never written by both at once: built-in sync stops writing a project as soon as the old sync tool folder is added or resumed over it, and old shared folders are paused right away.
- Added waiting reasons for each project in the File sync settings, naming the machine holding it up, plus a "Compare these projects: All / Chosen…" choice and first-index progress.

## 2.159.2 — 2026-10-26

- Fixed workspace sharing omitting projects owned by your other twin machine. The project list now includes them, shows inherited workspace selections, and counts them as shared.
- Kept local sharing changes when a twin is unavailable and reported incomplete saves instead of silently skipping projects.

## 2.159.1 — 2026-10-26

- Fixed deletions of files that built-in file sync placed on a Mac waiting for the next full scan, an hour or more, before reaching other machines; they now go out right away.

## 2.159.0 — 2026-10-26

- Added a File sync tab in Settings for admins that shows each machine and project, whether Joint Bob's built-in sync or the old sync tool moves it, what is left to copy, any problems, and the differences between machines.
- Added switches in that tab to move a project to built-in file sync and back; files stay on disk, and only that project's Joint Bob folders are removed from the old sync tool on every machine sharing it.
- Changed projects on built-in sync to get their status, rescans, handoff readiness, merge waits and worktree sweeps from the built-in engine.
- Added checks that block a move while a peer runs an older release, the project is nested in another project, or a folder Joint Bob does not own is in the way.

## 2.158.0 — 2026-10-25

- Activity Chat now searches conversation history and project files as needed instead of summarizing the whole history before answering, and keeps its own agent context for follow-ups.
- Added an effort selector and a read-only toggle to Activity Chat. Read-only is on by default; switching it off enables normal project tools, commands and actions.

## 2.157.0 — 2026-10-25

- Added writing of other machines' changes into projects switched to the built-in file sync engine, keeping replaced versions in the trash and saving conflicting edits as copies; no project is switched yet, so files are unchanged for now.

## 2.156.1 — 2026-10-25

- Fixed forcing a queued message that was already being sent showing "incomplete" errors; it now stops that send and starts the message once, without sending it twice.

## 2.156.0 — 2026-10-25

- Added GitLab as a secret provider, so its instance URL and access token can be stored, attached to projects and shared with agents like the other credentials.

## 2.155.3 — 2026-10-25

- Fixed Claude background agents being stopped 10 minutes after the agent answered, which left them "didn't finish before the previous session ended" and restarted them over and over.
- A turn waiting on a background agent is now stopped only after 24 hours without any activity, and any other turn after 30 minutes instead of 5, so long-running work is no longer cut off.
- Machines now send replication updates to each other much faster on slow disks.

## 2.155.2 — 2026-10-25

- Large deletions in the built-in file sync engine now go through at once, so the "confirm deletions" step in Settings is gone.
- Removed worktrees with many files now disappear on every machine instead of staying listed as live.

## 2.155.1 — 2026-10-25

- Fixed the built-in file sync engine to skip the files that each of your machines' the old sync tool ignores, so secrets and temporary files no longer show up as differences between machines.

## 2.155.0 — 2026-10-25

- Added peer comparison to the built-in file sync engine: while it is on for a project, machines compare their file indexes with each other and report the differences, without changing any files yet.
- Added administrator controls for the built-in file sync engine to view its differences and errors, repair a project, release held deletes and confirm replaced folders, and choose the projects it compares through a setting.

## 2.154.0 — 2026-10-25

- Added a built-in file sync engine, off by default; when an administrator switches it on for chosen projects, it only watches and indexes their files without changing them, and file syncing is unchanged.

## 2.153.0 — 2026-10-25

- Fixed nodes whose the old sync tool is stopped or missing being held back from starting; they now start straight away, can create projects and tickets, and sync again once the old sync tool is running.
- Changed startup so it no longer waits for the old sync tool's ignore-rule check, which now runs in the background.
- Fixed a failed the old sync tool folder setup blocking project creation; the project is still created.
- Changed the legacy skill-sync pause check: a stopped or missing the old sync tool no longer fails startup or blocks skill sharing; only a running the old sync tool that cannot confirm the pause still blocks skill changes.
- Changed ticket creation to no longer use the old global ticket folder.
- Fixed half-written files and node-local worktree folders being synced between your machines.
- Fixed a startup race where setting a worktree folder's download order could remove a machine that had just been added to it.

## 2.152.0 — 2026-10-24

- Added a Generate skill button to activity suggestions, which drafts a reusable skill from the conversation for you to review and edit; nothing is saved until you choose a destination and click Save skill.

## 2.151.0 — 2026-10-24

- Added a draggable left edge to the activity panel, so you can widen or narrow it; the width is remembered in this browser and the arrow keys adjust it too.

## 2.150.0 — 2026-10-24

- Changed dashboard mode to keep the dashboard agent's chat in a collapsible panel on the left, with its steps and answer shown live in the middle of the screen as it builds.
- Added a preview as soon as the first page of a dashboard exists, and a finished draft is test-refreshed at once.
- Changed closing the window to leave a dashboard agent running, and a notice with an Open button says when the draft is ready.
- Added live streaming to the side Chat, so answers appear as they are written, with Copy and Quote buttons on each message that copy its text or quote it into your next question.
- Changed the selected side-panel tab to show only its underline, without a raised background.
- Fixed the side Chat failing with "Prompt is too long" on long conversations; older context is now condensed to fit the model, and answers that used it are marked as such.

## 2.149.1 — 2026-10-24

- Fixed dashboards on a phone so they fit the screen, switch between Chat and Preview tabs, open from the project and conversation menus, and no longer show the previous dashboard while another loads.

## 2.149.0 — 2026-10-24

- Added dashboards for conversations, projects and workspaces, opened from the conversation header, a project's menu or the workspace header; describe what you want to see and the dashboard agent builds it with a preview you can test before you save. An entity can hold several dashboards and shows one at a time.
- Added a confirmation dialog in the app before a dashboard is deleted.
- Added manual dashboard refreshes that run a script without AI where it can, or one AI turn where it cannot. A failed refresh keeps the last good data and shows what the script printed.
- Added bundled charts, headline numbers, paged tables and status badges for building dashboards; dashboard pages run sandboxed, with no access to Joint Bob and no loads from the internet.
- Added dashboard sharing with chosen machines and clusters, and with your twins by default. Only the definition travels, each machine runs it for itself, and a received dashboard runs only after you approve its current files.
- Added a Dashboards section to Settings for the harness, model and effort of the dashboard agent on this machine.
- Changed dashboards so they cannot yet be built or refreshed on a multi-user machine.
- Changed the side Chat to show your question straight away and clear the box when you send it, so a new draft you start typing while the answer loads is kept.
- Added a queue to the side Chat for follow-up questions sent while an answer is still running; they wait in order, survive a reload, and each answer appears by itself when it is ready.
- Fixed conversations started in a project's worktree losing their earlier messages when their history loaded; the full history now comes back.

## 2.148.0 — 2026-10-24

- Added a log entry each time a request between your machines fails, showing where it stopped and how long each step took, without paths, request bodies, headers or secrets.
- Added a read-only Chat tab beside Activity for asking questions about a conversation without changing it; `/bob-btw` now opens this tab, and its history stays until you clear it.
- Changed auto-respond to look at an idle agent again after an interruption or a restored connection, resuming unfinished work within your instructions and answering your own unanswered messages first.
- Changed sync between your machines to skip database journal files and build caches, so test runs no longer leave hundreds of stray copies behind.

## 2.147.0 — 2026-10-23

- Changed every agent to receive all of a project's instruction files, including its CLAUDE.md files, the files they import and its path-specific rules, so Claude, Pi and Kiro follow the same project rules.
- Added an "Also read" line to the Activity panel's Instructions section that names the other instruction files a project's agents read.

## 2.146.1 — 2026-10-23

- Changed instruction files that only Claude or Pi used to read, such as CLAUDE.md, rules and AGENTS.md, to move into the shared AGENTS.md so every agent follows the same rules; text already there is not added twice and the originals are kept in a backup folder.
- Changed open pages to show saved or received instructions straight away, without a reload.

## 2.146.0 — 2026-10-23

- Added an Instructions section to the Activity panel that lists the two AGENTS.md files a conversation's agent reads, the shared one for every project and the project's own, and lets you view, create and edit each; only admins can save the shared file, and a save never overwrites a newer edit.
- Changed the shared AGENTS.md to sync to your other machines, where the newest edit wins and an open page refreshes when one arrives.
- Changed open conversations to reload their instructions before each new message, and empty instruction files to add nothing to an agent's instructions.

## 2.145.0 — 2026-10-23

- Added one memory folder per project, shared by its worktrees and tickets, that Claude, Pi and Kiro all read and write; it starts from the notes Claude already kept for the project, while background summaries and reviews and runs outside a project never use it.

## 2.144.0 — 2026-10-23

- Changed strict resource isolation so Claude, Pi and Kiro load nothing from machine or parent folders on their own: each receives the project's skills, commands, agents and instructions only through the app, and project Pi packages no longer load.
- Fixed Claude never loading the app's managed commands and agents, which were skipped in its generated plugin.

## 2.143.4 — 2026-10-23

- Changed file sync between your machines to skip build output, Terraform provider binaries, scratch folders and agent worktrees, so heavy generated files no longer slow sync down; copies already on each machine stay where they are.

## 2.143.3 — 2026-10-23

- Changed new worktrees to start from the default branch as it is on GitHub when created, with the folder's git-ignored local files but without other sessions' uncommitted work; repositories without a remote still copy the folder.
- Changed pull requests from a worktree to carry only its own edits, replayed on the base branch as it is at that moment, so they stop re-adding upstream changes; conflicting files are named instead of overwritten, and an open pull request that was already rebased is left alone.
- Fixed a machine's project checkout staying days behind the files synced to it once main had moved further; before a turn it now catches up to the newest commit those files hold.

## 2.143.2 — 2026-10-23

- Fixed every Claude turn failing with a "Cannot safely suppress blocked native claude skills" error when strict resource isolation was on and a skill was turned off for Claude; those turns now start normally.

## 2.143.1 — 2026-10-22

- Fixed webhook title templates being refused when the agent filled in the bracketed part of a new conversation's title, so the title now applies on each call.

## 2.143.0 — 2026-10-22

- Added conversation title templates to webhooks that start new conversations: the agent fills the bracketed part of the title on each call, and the fixed text stays exactly as you wrote it.

## 2.141.0 — 2026-10-22

- Added agent, model, effort and secret account choices to webhooks, so each call runs with the settings chosen for that webhook and the selected secrets are available in the conversation it reaches.

## 2.140.0 — 2026-10-22

- Added two-way skill sync with one direct twin: after you confirm a preview that makes the two match, skill additions, edits and deletions reach both sides, and skills a relay imposes stay untouched.
- Added sharing a workspace with chosen clusters, individual machines or relays, from a Sharing choice when creating it or a Share button on each workspace; machines that join a relay later receive it too.
- Fixed a workspace shared with a cluster not appearing on the other members until it had a project; it now shows up for them straight away, ready for their own projects and conversations.
- Changed stopped and failed Claude turns to say why they ended: a stop for the budget, by you or by inactivity names that reason, and a crash names how Claude exited and the tool it was running instead of a bare "failed after output".
- Changed Activity panel skill suggestions to name only new skills worth capturing from the conversation, and added a setting where this machine's admin can rewrite the instructions for them or reset them to the built-in text.

## 2.139.0 — 2026-10-22

- Fixed the Activity panel cutting off its statistics: the panel now scrolls as one column, and only the steps list scrolls inside itself.
- Added the summary instructions to Settings → Conversations → Activity summary: this machine's admin can rewrite what a summary covers and how it reads, or reset it to the built-in text.
- Changed how Settings picks who writes summaries: Written by offers Automatic, the conversation's own agent and model, or an agent, model and effort chosen there, each with its own picker.

## 2.138.0 — 2026-10-22

- Added a node choice to Settings → Resources for changing a trusted twin's skill and plugin activation, and removing several selected skills at once while keeping their backups.

## 2.137.0 — 2026-10-22

- Added a live status while auto respond decides an answer, naming the check it is running; it stays visible after a reconnect, and Stop now cancels the decision even when pressed before the check starts.
- Changed the Activity panel on phones to cover the conversation and scroll as one page instead of a narrow strip with nested scrolling.

## 2.136.1 — 2026-10-22

- Fixed skill names under an answer being cut off beside a long model label; they now wrap onto more lines so every name stays readable.

## 2.136.0 — 2026-10-22

- Changed scheduled tasks to stay out of Needs review by default; a task counts its completed runs only when you turn on its review setting.
- Changed webhook calls to stay out of Needs review by default, with a new webhook setting to count its calls; existing webhooks keep the quiet default.

## 2.135.1 — 2026-10-22

- Fixed the editor for a queued message spilling out of its bubble when the bubble is narrow; it now wraps inside the bubble.

## 2.135.0 — 2026-10-22

- Fixed a machine shutting down when the Claude CLI exits before reading its prompt (or a Pi worker stops mid-request); the run now fails with the CLI's own error instead.
- Added statistics and skill suggestions to the Activity panel. Statistics count turns, steps, failures, agent time, and how often each tool and skill was used; suggestions name up to three skills the summary writer thinks would help, either installed ones the conversation did not load or new ones for work it repeats by hand. Steps now start collapsed under their own header, and an answer shows the skills its turn loaded beside the model.
- Changed the terminal to dock along the bottom or the right of the workspace instead of covering the chat, with a draggable divider whose size and position follow your account.

## 2.134.0 — 2026-10-21

- Changed the Activity summary to update after each answer by default, even with the panel closed, by folding the new messages into the current summary.
- Added Settings → Conversations choices for when the Activity summary updates and which agent writes it (automatic uses the routing classifier when routing is on), and let a relay set them for its machines.
- Fixed the Activity summary scrolling sideways on long code or headings.

## 2.133.0 — 2026-10-21

- Fixed the Activity panel's summary being squeezed to a few pixels by a long list of steps; it now keeps its height and the steps scroll beneath it.
- Added a working line at the end of the chat that names the step running now and, when clicked, opens the Activity panel on its steps, staying until the turn ends; the Activity summary now stays pinned above the steps and collapses to one line.

## 2.132.0 — 2026-10-21

- Fixed Claude conversations showing every answer twice after they reload, because Claude Code's request records were read as chat.
- Changed the Activity panel to show one line per turn under each prompt, with that turn's steps grouped beneath it.
- Changed the Activity panel's summary to update while the agent works, at most every three minutes, and again when each turn ends.
- Changed the Activity summary to skip a prompt that has no answer yet and to keep the latest part of long answers.
- Changed earlier answers in a turn from the same model to drop their model chip, with their copy button moved to the timestamp row.
- Added Control+Option+Shift+S to show or collapse the Activity panel.

## 2.131.0 — 2026-10-21

- Added a `/bob-restart` command that reopens a conversation's session in place, keeping the conversation and its settings, and that refuses to run while a turn is still going.
- Added the file, command, pattern, or skill that each tool call in chat acted on to its collapsed row, so you can see what ran without opening its output, including in reloaded conversations.
- Fixed hidden scheduled runs still counting toward pending reviews and notifications; they now stay out of both, and their pending reviews return once the task is shown again.
- Added Check Claude sign-ins, Sign in, and Sign out for Claude MCP servers in Resources, so you can connect one to Claude without opening a terminal, including finishing from a browser on another machine by pasting its address.
- Moved tool calls and thinking out of the chat thread into an Activity panel beside each conversation, with a marker in the thread that opens the panel on its group of steps; the panel's open state lasts until the page reloads, after which it follows the window width again.
- Added a running summary to the Activity panel that updates as turns finish and on request, with the agent and model that write it chosen in Settings → Conversations.
- Redesigned the Costs dashboard with a hover chart comparing periods beside a What changed panel, skill status flags with a side panel on what stands out, a clusters overview, one ranked suggestions list, filter chips, a single estimate badge, and a progress line while it loads.

## 2.130.0 — 2026-10-21

- Fixed missing Deploy to prod and Hotfix icons in saved label settings, so built-in labels keep their icons unless you clear them.
- Added period and project controls to the usage Cluster and Repeated work views, independent of the dashboard filters.
- Changed usage analysis to use the 100 most recently active conversations in its own chosen period and project, instead of refusing projects with more conversations than that.
- Added a count of analyzed and total conversations to usage analysis results, with a note when some were left out.

## 2.129.1 — 2026-10-20

- Fixed missing Deploy to prod and Hotfix icons in saved label settings, while keeping custom icons and intentional icon removals.
- Removed the relay rules panel, its publish editor, and the receiving-node sync status from Resources, along with the badge that showed whether the selected relay blocks or enables a skill.
- Changed the Resources filter row to stay on one line, scrolling sideways on narrow screens instead of wrapping.
- Widened the cards in the usage changes panel.

## 2.129.0 — 2026-10-20

- Fixed built-in conversation labels such as Deploy to prod and Hotfix disappearing once you saved your own label list; they now always appear alongside your labels.
- Changed the AI-DLC driver auto-respond preset to answer routine AI-DLC plan and stage approvals itself, stopping only for decisions that need you, credentials, or destructive, production, or spending actions.
- Added a badge on Resources skills showing whether the selected relay blocks or enables them, updated as soon as you switch relays, and made skill search tolerate small typos in names.

## 2.128.0 — 2026-10-20

- Added a Source filter to Resources skills that lists each relay you joined with how many of its skills this node holds, and a "Show its skills" button that filters the list down to one relay's skills.
- Added a Group by source sort to Resources skills, with headings showing whether each skill came from a relay, another node, or this node.
- Changed the relay part of Resources into one section, with each relay's sync status shown beside its rules, the node list showing only nodes, and the how-to text shortened to a note.
- Changed relay-delivered skills to show a single "from" badge naming their relay, and removed the "managed here" badge from skills no relay controls.

## 2.127.0 — 2026-10-20

- Fixed the keyboard focus ring on the relay picker in Resources, which was cut off at the edge of its list.

## 2.126.0 — 2026-10-20

- Added Azure service principal as a secret account type, storing your tenant ID, client ID, client secret, and optional subscription ID for attached agents to use with Azure SDKs.

## 2.125.1 — 2026-10-20

- Changed relay rules to apply as soon as a machine joins a relay, covering blocks, enforced skills, MCP servers and plugins, with no separate Follow step; leaving the relay now removes all of them.

## 2.125.0 — 2026-10-20

- Added Jira as a secret account type, storing your site URL, Atlassian email, and API token for attached agents to use with the Jira REST API.

## 2.124.1 — 2026-10-20

- Fixed links in responses so URLs in inline code and code blocks are clickable, and a link labelled with a URL no longer nests a second link inside it.

## 2.124.0 — 2026-10-20

- Added "Deploy to prod" and "Hotfix" to the default conversation labels, with 🚀 and 🔥 icons.

## 2.123.1 — 2026-10-20

- Fixed the auto-respond status in the conversation toolbar so clicking it opens the auto-respond dialog, and it can be reached and opened from the keyboard.

## 2.123.0 — 2026-10-20

- Added offline availability for shared saved commands, so recipients keep them on their machine while the owner is offline, including after a restart.
- Changed shared saved commands to sync in the background, so edits and deletions reach connected recipients right away and missed changes are caught up on startup and every 30 seconds.
- Changed shared saved commands to stop being available once a machine leaves its cluster, is unpaired, or is blocked.

## 2.122.2 — 2026-10-20

- Fixed the auto-respond dialog opening late from the mobile focus menu, where it could pop up behind whatever you had moved on to. It now opens at once, and Save becomes available once the harness list loads.

## 2.122.1 — 2026-10-20

- Fixed app updates failing entirely when one file could not be downloaded, which could leave a page on an older version's styles and show each skill's agent switches as a tall stack of checkboxes. Offline pages also no longer mix in files from an older version.

## 2.122.0 — 2026-10-19

- Added a searchable project selector to the Issues view.
- Added editing of GitHub issue titles, descriptions, and open or closed state from the Issues view.
- Added delivery of enforced skill files from relays to the nodes that follow them, checked against the relay's signed digest and removed when the relay stops enforcing them or the node stops following.
- Changed relay-enforced skills to win over same-named skills on following nodes; the node's own copy is backed up and restored when it stops following.
- Changed relay skill updates to reach following nodes on reconnect and at startup, and a conversation that is busy during a change reloads its skills before its next message.
- Changed the Resources skills list to mark relay-delivered and relay-controlled skills, lock the agents a relay decides, and add a "Controlled by a relay" filter.
- Fixed the Resources layout shifting when switching to the Tools tab.

## 2.121.1 — 2026-10-19

- Fixed command search to rank visible names and accept abbreviations without matching hidden prompt text.
- Shared the machine owner's saved commands automatically with its twins, including existing commands, without changing sharing settings. Other local accounts remain isolated.
- Fixed Issues icons to use SVG DOM nodes and Git ignore checks to report early subprocess failures without an uncaught broken-pipe error.

## 2.121.0 — 2026-10-19

- Added an issue view to the Issues list that shows the full description and comments, with buttons to start a conversation on the issue, start one in a new worktree, or open it on GitHub.

## 2.120.3 — 2026-10-19

- Fixed dialogs opened from the keyboard drawing a square outline around their rounded card; buttons inside still show their focus ring.

## 2.120.2 — 2026-10-19

- Fixed skill deletion to clean up chained links without deleting their original targets, keep a recoverable backup of managed copies, and tolerate broken links when loading skills.

## 2.120.1 — 2026-10-19

- Fixed Resources paging so Next reaches every skill when descriptions wrap to different heights, instead of bouncing back to an earlier page.

## 2.120.0 — 2026-10-19

- Added sorting to the project Issues list by newest, oldest, recently updated, most or least commented, or title, and an All option for issue states.
- Changed Issues rows to match GitHub, with open or closed icons, colored labels, comment counts and opened or closed dates.

## 2.119.0 — 2026-10-19

- Added relay settings in Resources so a relay can block skills, MCP servers and plugins it has not enabled, or enforce its enabled ones, on the machines that follow it.
- Changed Resources to show each skill, MCP server and plugin's harness as a compact brand icon with on, off, or locked marks, and its switches as small pills, instead of text badges.

## 2.118.0 — 2026-10-19

- Added a + button to the Custom commands picker in conversations, so you can save a new named prompt without leaving the chat or losing your draft.
- Changed the chat's Custom commands button to a compact icon with a tooltip.

## 2.117.0 — 2026-10-19

- Added live checks to Ask AI in the Git view, including follow-up questions, so answers about things like pipeline history and durations are looked up read-only with the conversation's saved credentials, and say so when access fails.

## 2.116.4 — 2026-10-19

- Showed running Git pipeline jobs and steps with a spinning indicator that stops when reduced motion is on, and lined up job names beside their status in the pipeline list and graph.

## 2.116.3 — 2026-10-19

- Fixed Resources so tall lists and the panel scroll instead of cutting off content, and long skill descriptions wrap in full.
- Fixed the Auto-update option for Git repositories in Resources so its checkbox and label stay on one line.
- Moved the relay skill rules in Resources into a section that starts folded, with a short explanation of how publishing and following a relay's rules work.
- Showed how many relays this node follows in Resources, with clear messages when no relay is admitted or none is chosen.
- Moved rule publishing for this machine into its own collapsible editor, with the rule syntax and a note that publishing replaces the previous policy.

## 2.116.2 — 2026-10-19

- Switched two default task categories on OpenAI Codex from GPT-6 Sol to GPT-6.1 Sol.

## 2.116.1 — 2026-10-19

- Replaced the browser's plain confirmation box for deleting personal assistant items with an in-app dialog, where Cancel or Escape keeps the item.
- Removing a Git repository in Resources now removes everything installed from it, including edited copies, which are backed up; if any removal fails, the repository stays listed so you can retry.
- Showed each Git repository item in Resources as installed or not, with which agents may load it in new runs, and clarified the apply button and status messages so they no longer imply that open conversations changed.

## 2.116.0 — 2026-10-19

- Added Enable all shown and Disable all shown to Resources, which switch every matching agent choice at once, even on other pages; if any choice cannot be switched, none change.

## 2.115.0 — 2026-10-19

- Added a Custom commands button beside Send in chat, which lists your five most recent picks for the project and searches all available commands, including shared ones.
- Added sharing for custom commands with clusters, machines, workspaces, projects, or single conversations, where received commands are read-only.
- Added Share… for skills so each one can load only in the workspaces, projects, or conversations you choose.

## 2.114.0 — 2026-10-19

- Added project-level Git access with machine and repository selection, without opening a conversation.
- Added per-project and combined GitHub issue views with repository and state filters, search, and pagination.

## 2.113.0 — 2026-10-18

- Added a state filter to Resources that shows all, enabled, disabled, or agent-managed resources.
- Added per-agent on/off switches for skills, MCP servers, and plugins, including project MCP servers and plugins, with a "Use default" option to clear your choice.
- Showed resources that cannot be switched safely as read-only with the reason, including native Claude skills from user and project folders, which are managed in their source folder.
- Required strict resource isolation before changing MCP or Claude resource activation, and explained why when it is off. Pi skill controls remain available.
- Explained in Resources that enabled means allowed to load in new runs, not proof of use in an existing conversation.
- Renamed the chat's "Skills & tools" button to "Resources".
- Showed relays in policy lists by their environment and host address instead of the name stored on this machine.
- Renamed the auto-activate option to cover received skills, MCP servers, and plugins.

## 2.112.1 — 2026-10-18

- Stopped project MCP configurations and plugin aliases from bypassing disabled resources. Agents refuse to start when native resource discovery cannot enforce a block.
- Kept edited or unsuccessfully removed Git resources disabled when received resources are off by default.
- Kept the sharing dialog open until updated grants are loaded, so reopening it cannot restore old sharing choices.
- Kept each agent's on/off choice for shared skills, plugins, and MCP servers when relay blocks or the auto-activate default change.
- Added per-agent on/off switches for global plugins, the same as for managed and project plugins.
- Stopped peers from seeing your private plugins and MCP servers, and showed their on/off state on peers as plain enabled or disabled.

## 2.112.0 — 2026-10-18

- Added a search box to the review references dialog that filters worktrees and conversations without losing their selections.
- Kept the review references dialog's buttons in view while only its list scrolls.

## 2.111.1 — 2026-10-18

- Fixed plugins that appear under more than one name, such as through a symlink, so that switching one name off turns the plugin off for the agent, and each name's switch shows its own setting in the Resources list.
- Made the Pi packages shown in Resources match the packages loaded under the current isolation setting.

## 2.111.0 — 2026-10-18

- Fixed per-agent on/off switches for skills, plugins, and MCP servers so that turning one off holds for the agent it was set on, and the Resources list shows each agent's state.
- Added per-agent on/off switches for plugins from project folders, the same as for managed plugins.
- Hid the relay skill rules panel on the Skills tab when there are no rules or publishing to show.

## 2.110.0 — 2026-10-18

- Added Settings search for saved secret accounts by account or variable name, which opens the Secrets tab with the matching account highlighted.

## 2.109.0 — 2026-10-18

- Added Ask AI to pull requests, pipeline runs, and failed jobs in the Git view, which sends the item's details to the read-only reviewer as a question.
- Polished the pull request, pipeline run, and job lists and detail pages in the Git view with status badges, relative times, and durations.
- Rendered pull request descriptions and comments as formatted text.
- Showed a spinner as soon as a pull request or pipeline run opens, and a Try again button when GitHub fails to load it.
- Loaded a failed job's log automatically with its error lines highlighted.
- Added per-node control over which shared skills, plugins, and MCP servers each agent uses, with a Tools tab, a Plugins tab, and relay skill rules that a machine can follow or stop following.

## 2.108.0 — 2026-10-18

- Showed an "Auto-reply" tag on running conversations that are driving themselves, so you can see at a glance which ones are running without you.

## 2.107.0 — 2026-10-18

- Added a "Review implementation through tests" preset to the auto respond dialog, which reviews the agent's work at each pause and keeps going until the feature is built and its tests pass.
- Kept the "Receiving from nodes" status panel on the Resources page open once you expand it, instead of collapsing when the list redraws.

## 2.106.2 — 2026-10-18

- Made environment secrets attached, rotated, or removed mid-conversation apply to the next shell command right away, even during a running turn, without restarting the agent.

## 2.106.1 — 2026-10-18

- Replaced the name prompt for personal assistants with a dialog that explains what happens next, and let the conversation's assistant icon reopen its assistant.
- Added an All assistants link to the personal assistant page, and a note there that the assistant uses your existing conversation.

## 2.106.0 — 2026-10-17

- Added personal assistants, created from a conversation's More menu, that save links with screenshots, follow your instructions, and can be limited in their browser, terminal, and MCP tool use.
- Added sharing of links and screenshots from installed phone and Mac apps straight into a personal assistant.

## 2.105.0 — 2026-10-17

- Added Git repos under Resources, where you can add a repository, see its skills, Claude plugins, and MCP servers, and install the ones you pick for every agent on the node.
- Added checking and updating for Git repos, with an option to install new commits automatically as soon as a check finds them.
- Added sharing of Git repo installs with your other machines, which then get the same items, follow later updates, and lose them when the share is removed.
- Added announcements to receiving machines when a shared skill changes, while keeping local edits and skills a machine has dismissed.

## 2.104.2 — 2026-10-17

- Kept scheduled tasks running after a node restart unless they are set to pause on failure; the interrupted run is still marked failed as uncertain.

## 2.104.1 — 2026-10-16

- Made the secret accounts you own reach your twin machines automatically, even with the replicate checkbox off and when you attach them to a workspace, project, or conversation; that checkbox now only controls sharing with cluster members for shared projects.
- Kept project-owned secret accounts limited to their project on your twin machines.

## 2.104.0 — 2026-10-16

- Showed running, background, needs-review, and auto-respond status on each row of the conversation switcher, including recent conversations from other projects.

## 2.103.1 — 2026-10-16

- Showed a failed secret account save's error beside the Save button in red, where it stays until the next attempt, and made notices that appear while a dialog is open show on that dialog so they are no longer hidden behind Settings.
- Made the error on a secret scope dialog show in red instead of muted grey.
- Recorded failed secret account saves in the client log, and every rejected change request in the server log, with field names and reasons but never the submitted values.

## 2.103.0 — 2026-10-16

- Added previews of images, PDFs, and Word documents in a project file's View action, with Edit turned off for those files.

## 2.102.0 — 2026-10-16

- Added a Copy home-screen link action to the chat menu that copies the conversation link and shows how to add it to the home screen from Chrome.

## 2.101.1 — 2026-10-16

- Kept accepted prompts visible when reconnecting while a conversation starts, without duplicating prompts or blocking live output.
- Preserved completed scheduled reports when background work ends while a conversation opens.

## 2.101.0 — 2026-10-15

- Added Auto respond presets for reviewing work and driving AI-DLC, and put Auto respond directly in the mobile focus controls.
- Added conversation links that open directly in Joint Bob, a Share action, and PWA shortcuts for new conversations.
- Added lightweight worktree and conversation references when starting a new conversation.
- Added strict resource isolation so Pi, Claude, and Kiro can use managed resources without loading native user-level agent resources.
- Showed progress while Settings saves, with the Save button disabled, and a clear message when a save fails or succeeds.
- Kept mobile tools and both conversation filters accessible, and fixed clipped browser popup streams and monitoring icons.
- Preserved suggestion drafts while background usage reports finish loading.
- Retained relay transport errors through reconnects and retried WebSocket connections after polling fallback.

## 2.100.1 — 2026-10-15

- Showed the saved commands shortcut you have set in Settings, or a prompt to assign one when none is set, and clarified that picking a prompt pastes it into the chat draft without sending it.

## 2.100.0 — 2026-10-15

- Added an SSH account type to Settings > Secrets that keeps a host, port, username, private key or password, and an optional access expiry, and can fill in the host, port and username from a MobaXterm session file.

## 2.99.0 — 2026-10-15

- Added an Owner choice to Settings > Webhooks, so a webhook can be created, listed, edited, and deleted from an active twin's machine; it lives only on the chosen owner, an existing webhook's owner cannot be changed, and if that owner is offline the request fails rather than creating a copy here.

## 2.98.0 — 2026-10-15

- Added saved commands, which you set up in Settings, to paste a chosen prompt into the chat draft without sending it; Control+Option+Shift+L opens the picker.
- Made the auto respond badge on the open conversation in the list follow its live state, so a stop, resume, or turn-off shows at once and a stale list refresh no longer shows an old status.

## 2.97.1 — 2026-10-14

- Fixed searchable dropdown lists inside dialogs, such as the project list in the move dialog, so they float over the dialog and open upward when there is no room below; opening one no longer resizes the dialog.

## 2.97.0 — 2026-10-14

- Added an option to accept webhook calls only from listed senders, such as Telegram users, with an optional name for each one; the sender is read from the first field you configure that holds a value, and a Use Telegram bot fields button fills in where Telegram names the person.
- Made webhook calls from anyone not on the list, or naming no sender, stop short of the conversation; they are answered so Telegram does not retry them and are listed under Calls as Refused, with the sender's value and an Allow button.
- Made an empty sender list refuse every call, which lets you find your own ID in the Calls list before you allow anyone.
- Added the checked sender's name and ID to the top of each delivered webhook message, so the agent can tell household members apart.

## 2.96.0 — 2026-10-14

- Added an Accept attachments option for webhooks, off by default, so files sent to a webhook, such as screenshots or documents, reach the conversation as attachments; up to 4 images and 6 files travel with the prompt, the rest are saved to the project's attachments folder and listed by path, and the call's reply says how many files it accepted.
- Removed the webhook limits on calls per minute and on deliveries waiting at once, so a busy webhook is no longer turned away.
- Raised the webhook body limit from 256 KB to 100 MB.
- Changed long webhook payloads so they are no longer cut off: the first 20,000 characters are quoted in the message, and the whole payload is attached as a file.

## 2.95.2 — 2026-10-14

- Fixed searchable dropdown lists inside dialogs, such as the project list in the move dialog, being cut off with their own scrollbar; the list now shows in full inside the dialog, and each option's detail text is no longer clipped.

## 2.95.1 — 2026-10-14

- Fixed the conversation switcher ignoring mouse clicks on a Mac while Control was held; clicking a row now opens it, and hovering over a row highlights it.

## 2.95.0 — 2026-10-14

- Added a conversation switcher: hold Control+Option and tap Tab (Ctrl+Shift and Space on Windows) to step through your last 10 conversations from the main view or a canvas pane, then let go to open the one selected; a digit opens its row at once, and Escape cancels.

## 2.94.0 — 2026-10-14

- Added keyboard shortcuts in chat for the conversation actions, Mark done, Auto respond, Git, and Story, using Control+Option+Shift, shown on each button's badge; you can change them in Settings.
- Made the dialog for a conversation with two histories load when the app starts offline, so you can still choose to keep both, fork, or replace the history.

## 2.93.0 — 2026-10-14

- Changed sign-in on cluster machines so you can use your home machine's username or email, password, and authenticator code on another machine in your cluster, even when your home machine is offline, once that machine has synced your account.
- Added MFA setup at sign-in on cluster machines, which shows a setup key for an offline authenticator and one-time recovery codes to save before you continue.
- Added an email field to Settings > Account with a Change email button; it is hidden when you are signed in through another machine.
- Added a dialog for a conversation that has two histories, which lets you keep both, fork this machine's history into a new conversation, or replace it with the owner's history after a backup; nothing is overwritten without your confirmation.
- Made Settings save your terminal access changes along with the rest of the page.

## 2.92.0 — 2026-10-14

- Made auto respond check the agent's work before it answers: the responder now reads the changed files, looks at the diffs, and runs the tests the agent names, which can take up to 20 minutes, and a checkbox in the Auto respond dialog turns that off.
- Made auto respond ask the agent for a test, script, test page, or browser check when a change cannot be verified with what already exists, and run it before it answers.

## 2.91.3 — 2026-10-14

- Fixed the Runs on picker showing a healthy machine as offline when its answer came over the relay, which takes a couple of seconds; the picker now waits up to 5 seconds for each machine to reply.

## 2.91.2 — 2026-10-14

- Fixed the mobile Tools & actions menu's Agent and Effort rows, which could not open their choices; they now list the options as buttons, like Runs on, and stay open after you pick one.

## 2.91.1 — 2026-10-13

- Fixed the mobile Tools & actions menu, which showed two icons on each row and put the Story button and the Auto stopped badge at the top right, out of line with the rest of the menu.

## 2.91.0 — 2026-10-13

- Added a search box to the top of Settings that finds any section, field label, or heading and opens it, and Cmd/Ctrl+F focuses it; on a phone the search box has its own row.
- Grouped the Settings sections into You, Workspace, Agents, Network, and This node, each with an icon, so they are easier to scan.
- Added a search box to Settings > Secrets and to the secret account picker, which can also filter by provider.
- Fixed the Settings dialog, whose panels and buttons had been laid out inside the sidebar since 2.89.0.
- Removed a secret search box that had appeared in the Add project dialog, and fixed the sign-in MFA labels, which had been nested inside each other.

## 2.90.0 — 2026-10-13

- Added an Auto badge to each conversation row in the list that shows how many replies auto respond has written while it answers, or says Auto stopped with the reason on hover, and the list now refreshes as that state changes.

## 2.89.0 — 2026-10-13

- Added an Auto respond button to the chat toolbar that opens a dialog for turning auto respond on in a conversation and setting its model, effort, instructions, stop conditions, and response limit, with a status note in the toolbar while it is active.

## 2.88.0 — 2026-10-13

- Added auto respond, which hands a conversation's turn-taking to a second model: when the agent stops with nothing queued, it writes your next message within the stop instructions and response limit you set, and its replies carry an Auto badge that stays after reopening.
- Made auto respond stop with a stated reason when its stop instructions or response limit are reached, when you press Stop or type a message, when a turn fails, when the responder fails, or when its budget runs out, and let Resume restart the count.

## 2.87.0 — 2026-10-13

- Made worktree pull requests leave out files your project's git ignores, and upload their files eight at a time.
- Made a retry after an interrupted worktree pull request reuse its branch and open pull request instead of failing.
- Added a Git setting for the worktree command timeout, which defaults to 360 seconds and can be set from 60 to 3,600; agents receive it when they start.

## 2.86.3 — 2026-10-13

- Made the chat's Story button open a conversation's saved story on the section and page you left, reopen a story that is still being written, and write a story only when the conversation has none, instead of writing a new one on every press; the story now includes the pending files the conversation claimed.
- Added a Back to story button after you jump to a turn in the chat, which returns you to the same story page and disappears once another conversation is opened.
- Made a conversation's commits appear even when Git printed no confirmation for them, by matching commits made during the turn's tool calls.
- Made the Components tab explain why a story has no files.

## 2.86.2 — 2026-10-13

- Stopped the server freezing for seconds at a time while it searched for older items to sync to a machine that already had them all, and while it totalled usage across many projects in the project list.

## 2.86.1 — 2026-10-13

- Stopped resending synced events every few minutes to a machine that keeps refusing them, which had frozen slower machines for seconds at a time; such a machine is now left alone for an hour, or until it comes back online.
- Made open pages check for browser sign-ins every fifteen seconds instead of every two while no browser is running, so idle pages ask each machine far less often; checking speeds back up as soon as a browser starts.
- Stopped the server freezing for seconds at a time while it searched for older synced items to offer a machine that may be allowed to see little; new items now go out right away, and the older ones are picked up gradually in the background.

## 2.86.0 — 2026-10-13

- Made busy nodes respond faster by skipping repeated database and file lookup work on every conversation listing and background refresh, so conversation lists load sooner.
- Made quick notes shared from another machine update when that machine changes them and when it comes back online, instead of being re-checked every two seconds.
- Made a machine's answers to another machine's catch-up requests reuse each project's shared conversation list until that project's conversations change, so catching up spends less time re-listing transcripts.
- Made the server save a 30-second CPU profile of itself when it stays busy, or when an operator asks for one, so a slow server can be traced to the code using its time.

## 2.85.1 — 2026-10-13

- Made the performance log record separately whether the open conversation list and the spanning list were built fresh or reused, so a slow list can be traced to whether it was rebuilt.

## 2.85.0 — 2026-10-13

- Moved Change story… out of the conversation menu into a Story button beside Tasks in the chat toolbar.
- Made a story open on its first finished section while it is still being written, instead of waiting for the title and overview; unfinished sections are marked as being written in the rail, and a section you pick stays where it is.

## 2.84.0 — 2026-10-13

- Added an admin-only PR file limit in Settings' Git tab, which sets how many changed files a pull request shows, explains, and can carry, from 1 to 3,000 (the default is 1,000, up from a fixed 500).

## 2.83.0 — 2026-10-13

- Added performance-log entries that show whether each project's conversation list was built fresh or reused from one already in progress, so the time that sharing saves can be measured.

## 2.82.1 — 2026-10-13

- Removed Automations and the browser monitors that watched a signed-in page for new messages, so they no longer run or appear in any project.

## 2.82.0 — 2026-10-13

- Added a Change story… item to each conversation's menu that explains what the conversation did from its own turns, so a conversation with no commits or pending files gets a story instead of a "Nothing to explain" error.

## 2.81.0 — 2026-10-13

- Added a skill page that opens when a skill is selected, with its usage statistics beside the same figures across all skill turns and its SKILL.md as installed on this node.
- Added a trend line, request count, token count, cache share, project count and the agents that loaded each skill to the skills table.
- Added a What changed panel under the Costs period cards, which compares this month or week so far with the same days of the previous period and explains the cost change, with a table of totals and the projects, models and skills that moved most.
- Added a Suggestions view, read only when opened, that lists installed skills to remove or review (never or long unused, failing or overlapping) and recurring kinds of work that could use a skill, with a draft to review; nothing is installed or removed without your approval.

## 2.80.1 — 2026-10-13

- Made the open project's conversation list share one build in progress when several pages and panels ask for it at the same moment, so a slow machine no longer repeats the same work; each request still gets a fresh list.

## 2.80.0 — 2026-10-13

- Added a once-a-minute performance total of every request and step, fast ones included, and a report that summarises a chosen time window so the effect of a change can be measured.

## 2.79.0 — 2026-10-13

- Rebuilt the Costs dashboard's Skills & time tab as a sortable table with one row per skill, combining every folder and node that loaded it, showing turns, conversations, cost, cost per turn, failed tool calls, median turn time and last use; selecting a row shows the models it ran on.
- Added totals that compare turns which loaded a skill with the rest of the period, and up to four cards that call out the most used skill and any skill whose turns fail, run longer or cost clearly more.
- Added a "Not used" list of installed skills that no agent loaded during the period.
- Added a Days view that sets each day's cost beside its turns, failures, median turn time, queue time and tool time, and an Hours of day view that totals the period by local hour.
- Made the skill tables fit the window and page instead of running on as one long list.
- Made each report on the tab load separately, so one that fails leaves the others in place.
- Counted skills Claude loads through its Skill tool, reading earlier Claude transcripts in the background to find loads made before this update.
- Made the skill report read only the requests that use skills, so a month loads in under a second and the full history, which it used to refuse, loads in about 2.7 seconds.

## 2.78.0 — 2026-10-13

- Added a Node button to focus mode's quick actions on phones that names the node a conversation runs on and lets you switch to another one.
- Clarified the browser sign-in alert, which now names the browser, project and conversation that need you and points to that conversation's Browser panel.
- Made a machine whose local git commits were replaced by synced files catch up to the cluster's version, keeping the abandoned commits recoverable from its git history.

## 2.77.5 — 2026-10-13

- Made the running and review lists update only the project a changed conversation belongs to, so an agent's progress no longer reloads every project's list.
- Made a scheduled task's History button open and close its run history in place, so a second click hides it.

## 2.77.4 — 2026-10-12

- Stopped the agent resource conflict warning from repeating every 30 seconds; it is now logged once and again only when the number of waiting conflicts changes.
- Made the running and review lists quicker again: a project that has not changed is now reused for up to a minute instead of ten seconds, and sign-ins, settings and other changes that do not affect conversations no longer make every project's list reload.

## 2.77.3 — 2026-10-12

- Made the running and review lists quicker to refresh, since a change now rebuilds only the project it belongs to instead of every project.
- Stopped background sync from repeatedly contacting a machine that is switched off, and now check it less often, logging repeated failures once instead of on every attempt.
- Made queued changes reach a machine as soon as it returns, instead of waiting for each item's own retry time.
- Made a machine that starts or wakes from sleep tell its cluster and twins it is back, and catch up on their conversations at once.
- Stopped retrying a machine that is reachable only through a relay on every request; its address is now tried once an hour.
- Fixed syncing between machines failing with "database is locked" when a running conversation saved at the same moment.
- Updated each machine on its own, so a machine still finishing a conversation turn that an earlier update interrupted no longer holds the others back; it is retried every three minutes and updated once that turn ends.
- Stopped a machine that refuses an update from telling open pages it is restarting and dropping their connections.
- Fixed an interrupted update leaving a lock behind that made the next update wait five minutes before giving up.

## 2.77.2 — 2026-10-12

- Fixed old sync conflict copies, more than a day old, being merged back into files that have changed since; they are now listed for you to choose a version by hand.
- Fixed open pages rescanning every project while a Claude conversation was running; each save now refreshes only the project that owns that conversation, and a growing conversation is read only from where it last stopped.
- Worktrees now leave out bulky package folders such as Python site packages and NuGet files, so they are smaller and quicker to create.

## 2.77.1 — 2026-10-12

- Fixed settings saved with a model the picker no longer offers being rejected, so turns interrupted by an update can resume on the model they were using.
- Fixed project running and review badges splitting across lines in narrow project cards, and the connection dot now pulses only while a conversation is working.

## 2.77.0 — 2026-10-12

- Added spend budgets: a cluster's manager sets a limit for everything shared into the cluster and defaults for each workspace, project and conversation, per hour, day, week, month, year or in total, and owners can add tighter limits to their own projects, conversations and workspaces.
- Cluster members see the cluster budget read-only in Settings, and the manager sees which members have not yet confirmed it.
- Budget warnings appear above the composer from 80% of a limit and say why work stopped; a turn starts only when every applicable budget has room, a running turn is stopped at the next minute check, and a refused scheduled run is recorded without disabling its task.
- Fixed the Costs dashboard timing out on large histories; totals show at once, each breakdown fills in as it loads, and a breakdown that fails no longer blanks the rest.
- Fixed a conversation continued on two machines stopping with a "Divergent transcript" review request when nothing you sent was lost; the owner's history now loads automatically and this machine's copy is saved aside.
- Fixed a deleted dev-cluster scratch folder never being removed on another machine, which left sync reporting folder errors until it was cleaned up by hand.

## 2.76.1 — 2026-10-12

- Fixed the last word of a labeled conversation title showing in a different size and colour from the rest of the title.

## 2.76.0 — 2026-10-12

- Focused mode now offers one-tap buttons for Agent, Model, Effort, Mark done, and Tools, each with its own icon and colour; the menu closes as soon as you pick one.
- Terminal access settings now sit under Node settings, with separate sections for terminal access on this node and from other nodes.

## 2.75.0 — 2026-10-12

- Fixed Compare periods requests aborting while loading; comparisons now use focused daily totals, preserve snapshots, and support cancellation and timeout retries.
- Added observed skill attribution, turn and tool timing, and day/hour cost views with timezone and coverage details.
- Added scoped local analysis with evidence-backed suggestions and explicitly reviewed skill drafts; nothing is installed or shared automatically.
- Added cluster cost reports limited to explicitly shared projects the signed-in account can access.

## 2.74.0 — 2026-10-12

- Added optional CPU and memory limits, off by default, for one conversation's shell commands under Settings > Shell commands; commands over the CPU limit run slower, and a command over the memory limit is stopped with the reason in its output.

## 2.73.1 — 2026-10-12

- Fixed a webhook call whose agent could not start opening a blank conversation; the conversation now shows why it could not start.
- Fixed open pages rescanning every project each second while a conversation ran in the open project, which kept the server busy and made everything slow.

## 2.73.0 — 2026-10-11

- Accounts now require email addresses and support signing in by email; node admins can block specific nodes from connecting.
- Node administrators can invite members to sign in with their own accounts; terminal access and settings are managed separately by role.
- User messages now show who wrote them by email; multi-user conversations attribute each message to its author and persist the attribution across reloads.
- Each member now has their own projects, secrets, workspaces, and settings; admins manage accounts and can transfer the admin role from the Users tab.
- Agents, shells, and terminals now run in separate OS accounts when multi-user mode is enabled, providing process and network isolation.
- Members can now join clusters independently and visit cluster nodes; their settings, preferences, and pins follow them there.
- Your projects appeared on the other nodes you signed in to, marked “At home”, while they kept running on your home node; you could hide any one project or turn this off in Settings.
- Conversations started in a worktree on another machine now appear under that worktree right away, before its files finish syncing; until they arrive, the worktree shows a note in place of its menu, and renames and deletions reach those conversations too.
- Walled off the people sharing one node from each other, so no member could see another member's conversations, projects, or secrets on that node.
- Fixed member accounts arriving from another node failing to save when they had no email or account ID, and conversation transfers and push subscription moves refusing members whose account name differed from their sign-in name.
- Fixed the focus border of the field you are editing being clipped at the left and right edges of the scheduled task editor.

## 2.72.3 — 2026-10-11

- Fixed the focus border of the field you are editing being clipped at the left and right edges of the scheduled task editor.

## 2.72.2 — 2026-10-11

- Fixed conversations started in a worktree on another machine being listed as plain conversations until the worktree's files finished syncing; they now appear under their worktree straight away, with a note in place of its actions until the files arrive, and renames, colour changes and deletions reach them too.

## 2.72.1 — 2026-10-11

- Agent instructions now say that a scheduled task's prompt counts as your request for a worktree, so the rule against agents creating worktrees on their own cannot stop a run that asks for one. No scheduled run had been refused.
- Fixed idle machines repeating the same sync and lookup work every few seconds: file sharing with a twin, deliveries to an offline node, and conversation lists now wait out a backoff or skip work nothing needs, and database lookups run faster on the homeserver.
- Fixed open pages reloading their lists every 15 seconds when a folder could not be watched on Linux; failed watches now retry with longer and longer waits, up to ten minutes.

## 2.72.0 — 2026-10-11

- Added copying or moving a conversation to another project. A copy is written before anything is removed, so a failed move leaves nothing duplicated; a move is refused while the conversation is busy, and a conversation owned by another machine in the cluster is handed to the cluster owner to transfer.
- Fixed conversations that stayed on "Connecting…" and never opened. A conversation whose only message was the automatic start command could not be reopened after a dropped connection, from a phone, or from another machine's list, and a conversation tapped right after the page loaded did nothing.
- When a machine refuses to open a conversation, the page now shows the reason and backs off to retrying every 30 seconds instead of every second and a half, and it drops the conversation from the list only once that machine has refused it.

## 2.71.6 — 2026-10-11

- Fixed typing a letter in the classification picker no longer selecting a label: since labels gained icons, pressing B did nothing because each option's text starts with its icon. Typing now matches the label's name again.
- Fixed the Invite a node and Close cluster buttons sitting flush against the node strip below them in Settings → Cluster.
- Fixed the new quick note button beside the project search looking unlike the buttons around it: it had no outline and an oversized icon.

## 2.71.5 — 2026-10-11

- Fixed the app staying on its loading screen when opened on a phone through a relay; requests past the relay's per-address limit now wait their turn instead of being refused.

## 2.71.4 — 2026-10-11

- Fixed a new browser failing with "Choose a browser machine in Settings first" when no browser machine was set, which stopped scheduled runs; it now opens on the machine the conversation runs on.

## 2.71.3 — 2026-10-11

- Fixed conversation label icons dropping onto their own line beneath a long title; the icon now stays beside the title's last word.

## 2.71.2 — 2026-10-11

- Fixed pressing Enter in a webhook's name field submitting the whole Settings form; a webhook missing its name, project, or conversation now says which field to fill in.

## 2.71.1 — 2026-10-11

- Fixed label icons not showing when the app opens offline from its cache.

## 2.71.0 — 2026-10-10

- Added pasting images straight into a quick note, which attaches them the same way choosing an image file does.
- Fixed the chat toolbar shifting the conversation up and down when the model, reasoning level, or running task count changed; in narrow panels its buttons now wrap instead of running past the edge.
- Agents no longer create a worktree when a refused git command suggests one; they keep working in the conversation's folder and create a worktree only when you ask.

## 2.70.0 — 2026-10-10

- Added webhooks, managed in a new Webhooks tab in Settings: each gets a secret URL that, when another service calls it, adds the call to a chosen conversation or starts a new conversation in a chosen project.
- Agents no longer create worktrees on their own; they work in the conversation's folder and create a worktree only when you ask for one.

## 2.69.0 — 2026-10-10

- Added emoji icons for conversation labels, which show in place of the label's name in lists and filters; you can type an icon or have an agent pick one in Settings.

## 2.68.6 — 2026-10-10

- Fixed the chat toolbar always pushing its action buttons onto a second row; they now share the model and reasoning dropdowns' row when there is room and drop below as a group when there is not.
- Added emoji icons for conversation labels, which show in place of the label's name in lists and filters; you can type an icon or have an agent pick one in Settings.

## 2.68.5 — 2026-10-10

- Project worktrees that no conversation has started in are removed 30 minutes after they were created, instead of 10, and are kept while anything inside them changed in the last 30 minutes.

## 2.68.4 — 2026-10-10

- Fixed the right-hand filter dropdowns in the conversation list so they open inside the list's lane instead of making the whole list scroll sideways.

## 2.68.3 — 2026-10-10

- Scheduled-task runs no longer use up the conversation list's 50-row limit, so a task that runs often no longer hides your ordinary conversations from history.

## 2.68.2 — 2026-10-10

- Marking a worktree's last conversation done now removes the worktree right away, without checking whether it was merged, so the action is faster and finished worktrees no longer linger.

## 2.68.1 — 2026-10-10

- Retire deleted projects through signed twin policy delivery, repair legacy owner orphans, and clear obsolete conversation-history sync errors without removing project files.

## 2.68.0 — 2026-10-10

- Removed finished worktrees automatically every 30 minutes on every machine, including ones with unmerged edits or open pull requests.

## 2.67.0 — 2026-10-09

- Moved joined relays from Settings > Cluster to a new Joined relays tab in Settings > Relay, so all relay settings are in one place.

## 2.66.2 — 2026-10-09

- Show twin synchronization failures directly in cluster member rows, the node inspector, and the machine's Twins tab, with a read-only status refresh and recovery guidance.
- Name the affected projects in conversation-history sync errors instead of showing only the first low-level failure.

## 2.66.1 — 2026-10-09

- Added cluster deletion for owners, letting other nodes leave while keeping their local copies.

## 2.66.0 — 2026-10-09

- Removed project worktrees with no conversation ten minutes after they were created, even when they had a pull request or unmerged changes.

## 2.65.0 — 2026-10-09

- Removed project worktrees that never got a conversation ten minutes after they were created, keeping any that still have unmerged changes.

## 2.64.0 — 2026-10-09

- Added relays, so a machine without a public address can be reached by its cluster peers and your phone through a machine that has one; direct addresses and Tailscale are still tried first.
- Added relay serving in Settings > Relay, where you can issue tokens or approve access requests with pairing codes, name machines, set usage caps, review an audit log, and limit relay use to your own machines.
- Added remembering of the relay that last worked for each peer in Settings > Cluster > Relays, so it is tried first and another relay takes over automatically when it goes away.
- Relayed machine connections are end-to-end encrypted, so a relay only forwards traffic it cannot read, and a long-polling fallback keeps them working where WebSockets are blocked.
- Added phone sign-in at a relay's address with two-factor authentication, and each relay lists the phone addresses that work now, each with a QR code.
- Machines can close phone sign-in to other machines' users, which also disconnects those users' open phone sessions.
- File sync can use a relay as a tunnel before public relays are tried.
- Traffic through a relay carries only machine routes and never counts as local, so existing sharing rules still apply.

## 2.63.0 — 2026-10-08

- Added creating GitHub pull requests, including drafts, from the pull request tab.
- Added reopening closed pull requests and merging open ones by merge, squash, or rebase from the pull request tab, each after a confirmation.
- Added an "Explain this PR" action on pull requests and a PR number or URL field in the Story tab that writes a story from a pull request's description and GitHub diff.
- Pull request details now show when a pull request is merged or a draft.
- Story tab headers show the pull request a story came from.

## 2.62.5 — 2026-10-08

- Worktrees with no visible conversations now stay in a collapsed Other worktrees section instead of filling the list after reload. Their actions remain available, and newly created worktrees open immediately.

## 2.62.4 — 2026-10-08

- Sharing a project's files with a peer no longer stops for the whole batch when one project fails to set up; the other projects still sync and the failed one is logged.

## 2.62.3 — 2026-10-08

- Finished worktrees whose pull request was merged are now removed only when their local files match the merged code, and a kept worktree shows the reason next to its conversation group.

## 2.62.2 — 2026-10-08

- Moved the new scheduled task action into the dialog footer as a plus button, so it stays visible while scrolling.

## 2.62.1 — 2026-10-08

- Fixed conversations that loaded before the worktree list being filed under the project folder, and worktree groups no longer wait for finished-worktree cleanup before they appear.

## 2.62.0 — 2026-10-08

- Marking the last conversation in a worktree done now deletes that worktree when it has no unmerged changes or running work, and finished worktrees from earlier versions are cleaned up when the list opens.

## 2.61.3 — 2026-10-08

- Scheduled task dialogs keep their action buttons visible while the task list or editor scrolls.

## 2.61.2 — 2026-10-08

- Fixed long worktree names pushing conversation cards past the edge of the list, and the desktop conversation list now scrolls inside its own column again while the chat stays in place.

## 2.61.1 — 2026-10-08

- Fixed the installed app staying on an old version after an update: it now checks for updates as soon as you switch back to it and reloads itself into the new version, or asks you to reload if you are in the middle of typing a message.

## 2.61.0 — 2026-10-08

- Rebuilt the default model routing around six task types (questions, terminal and git work, simple edits, multi-file coding, debugging, and planning), each sent to a model matched to that task: Haiku, Sonnet and Opus on Claude, and GPT-6 Luna, Sol and Astra on Pi.

## 2.60.0 — 2026-10-08

- Added a Tasks icon to the chat action row, and chat toolbar icons now share one size with their names appearing in a quick tooltip instead of the slow native one.

## 2.59.1 — 2026-10-08

- Fixed the desktop conversation list, which scrolled inside its own column; it now scrolls with the page while the chat stays in place.

## 2.59.0 — 2026-10-08

- Added a per-task option to hide a scheduled task's conversations from history, and each project remembered its own "Show done" and "Show scheduled" settings across reloads.

## 2.58.0 — 2026-10-08

- Chat toolbar actions were turned into icons, with each action's name shown as a tooltip on hover; dropdown menu items kept their labels beside the icon.

## 2.57.0 — 2026-10-08

- Added keeping the uncommitted edits each worktree was created with, syncing them to other machines, and a warning on pull requests that change those files.

## 2.56.0 — 2026-10-08

- Added a scheduled-task option to skip review for completed runs, and hid scheduled conversations from the chat list behind a "Show scheduled" toggle.

## 2.55.1 — 2026-10-08

- Fixed story generation, which 2.55.0 refused on every request with "API error: 403".
- Story sections opened as soon as the reviewer finished writing each one, with a progress bar and per-section status showing which sections were still being written.

## 2.55.0 — 2026-10-07

- Story generation displays real-time progress as sections complete, eliminating the wait for full explanations.
- A worktree can no longer be deleted while a conversation started in it is running, and agents that start a worktree conversation are told to leave that issue to it instead of fixing it in the project folder or pushing to main themselves.

## 2.54.1 — 2026-10-07

- Worktree folders pull their small metadata files (node paths, conversation markers) before the bulk copy, so a conversation a scheduled task starts in a new worktree shows up on other nodes without waiting for the whole worktree to sync.

## 2.54.0 — 2026-10-07

- Agents and scheduled tasks can now create isolated worktrees, start conversations within them, and open pull requests directly from changes, enabling automated issue discovery and fixing.
- Worktrees are provisioned with the project's .env files and symlinks to installed dependencies, without syncing builds or binaries.
- Worktree scanning no longer follows symlinks.

## 2.53.0 — 2026-10-07

- Agents and scheduled tasks can now create isolated worktrees, start conversations within them, and open pull requests directly from those changes, enabling automated issue discovery and fixing.
- Worktrees are now provisioned with the project's .env files and symlinks to installed dependencies without syncing builds or binaries.
- Worktree scanning no longer follows symlinks, preventing build artifacts from being indexed.

## 2.52.0 — 2026-10-07

- New conversations can now start in their own worktree, automatically named after the conversation title—enable in Settings → Conversations.
- Error reports are now sent to ntfy topics for monitoring—enable in Settings → Notifications.
- Empty conversations are now automatically deleted after an hour of inactivity.
- Conversations no longer reload repeatedly in the background when you switch away from the tab.

## 2.51.0 — 2026-10-07

- Conversations in worktrees now organize under a collapsible section in the conversation list instead of filter chips.
- Transcript replication now continues past failed transcripts when syncing with cluster peers, and conversations in worktrees are properly included in ownership transfer lookups.
- Cluster ownership transfers are now more reliable when communicating through Tailscale relays by accounting for higher latency.

## 2.50.1 — 2026-10-07

- Workspaces and conversations now accept multiple accounts with the same environment variable names. Agents can choose an account for an individual command without exposing its values or silently using the wrong account.
- Fixed the offline shell manifest to include the ntfy manager.

## 2.50.0 — 2026-10-07

- ntfy service sharing is now event-driven: changes push immediately when shared or edited instead of retrying on a timer.
- Nodes pull shared ntfy services from peers on startup or cluster rejoin instead of waiting for peers to push them.
- ntfy service tokens are validated against the server before saving.
- Add-service form is hidden while managing a service to avoid confusion between edit and add token fields.
- Messages view now suggests concrete topics and reloads them after a token is saved.

## 2.49.2 — 2026-10-07

- Fixed duplicate output when reattaching to a Claude session mid-turn.

## 2.49.1 — 2026-10-07

- Secret account pickers now show why a workspace or conversation assignment failed instead of silently ignoring Save.

## 2.49.0 — 2026-10-07

- Share dialog now shows a progress spinner while services are being delivered to cluster members.
- Service rows display the count of nodes still waiting to receive the service, updating in real-time until all nodes have it.
- Service sharing is now persistent—selections are stored and delivery automatically retries when offline nodes reconnect.
- Nodes joining a cluster after services have been shared now receive previously shared services.
- Changed services are automatically re-sent to all nodes in the cluster.
- Settings now includes an ntfy manager for administering topics (access grants), viewing messages (paginated reader), managing users, and rotating admin tokens.
- New agent CLI commands support ntfy management and administration.

## 2.48.0 — 2026-10-07

- Agents can now read ntfy topic messages and, with an admin token, list, create, update and delete topics (access grants) and users through the ntfy CLI.
- Project reconciliation now skips folders that haven't been created in the old sync tool, allowing automatic recovery when sync folders are missing.

## 2.47.6 — 2026-10-07

- Fixed project reconciliation failing when the old sync tool folders that don't exist are excluded from the update.
## 2.47.2 — 2026-10-06

- Fixed project reconciliation failing when sync folders haven't been created in the old sync tool.

## 2.47.1 — 2026-10-06

- Fixed ntfy share dialog layout so labels remain readable and visible inside the dialog.

## 2.47.0 — 2026-10-06

- npm harness updates now install atomically and leave the live harness unchanged if an update fails.
- Agents are now prevented from creating git branches or worktrees; isolated work uses Joint Bob worktrees instead.
- Projects can have worktrees: synced copies of the project's code and text, without packages, builds or binaries, that reach every node sharing the project. Deleting a worktree removes it on every node.
- Worktrees appear as coloured chips above the conversation list. A conversation started in a worktree runs there on any node and shows the worktree's colour and name. Merge to project brings the changes back and lists conflicting files instead of overwriting them.
- Cluster labels in share dialogs now wrap instead of truncating when names are long.

## 2.46.0 — 2026-10-06

- Story tab now lets you manually add commits by typing their hashes.

## 2.45.2 — 2026-10-06

- Story tab now shows line counts for oversized diffs instead of refusing to generate the explanation.

## 2.41.0 — 2026-10-05

- The Story tab now lets you pick past commits or pushes and generate a story explaining them without creating a conversation, with picks persisting across Pushes and Commits tabs.

## 2.40.0 — 2026-10-05

- Git review now includes a Story tab with interactive flow diagrams, conversation context, step-by-step examples, and implementation details that explain code changes without reading diffs.

## 2.39.0 — 2026-10-05

- Secrets shared with a cluster are now selectable in the cluster sharing dialog, letting you control which credentials every node receives.
- Secrets attached to mirrored workspaces now reach recipient nodes correctly through their projects.

## 2.38.0 — 2026-10-05

- Cloudflare secrets now support optional Stream API, account, customer, and signing credentials.

## 2.37.1 — 2026-10-05

- Secret account dialogs now maintain a fixed height and scroll internally instead of resizing when adding variables.

## 2.37.0 — 2026-10-04

- Replicating secrets now automatically sync to active cluster nodes when created or updated.

## 2.36.1 — 2026-10-04

- When a turn ends on one machine, the other machine now shows the conversation as needing review straight away, instead of showing it as reviewed for up to 30 seconds while its copy of the transcript caught up.
- An offline machine no longer delays how quickly the others see a conversation start or stop running (about 2 seconds instead of 6).
- A review marked on a draft conversation now stays marked on that machine after the draft becomes a saved conversation, as it already did on other machines.

## 2.36.0 — 2026-10-03

- GitHub accounts can now hold both an API token and SSH key; the app automatically routes git requests to the matching account by owner and protocol.
- Generate new SSH keys or upload existing ones directly from the browser, with fingerprints displayed for GitHub verification.
- SSH connections validate against GitHub's pinned host keys to prevent man-in-the-middle attacks; custom SSH aliases are trusted when configured through ssh -G.
- SSH remote URLs automatically rewrite to your preferred git protocol (SSH or HTTPS) per account.
- Pipeline and pull requests tabs automatically use the correct GitHub account's token per repository.

## 2.35.3 — 2026-10-03

- Claude transcripts now display the version with the most recent activity when duplicates exist, and repair stale copies during synchronization.

## 2.35.2 — 2026-10-03

- Listing models no longer crashes a node when the Claude CLI exits before answering; the picker falls back to the built-in Claude aliases.

## 2.35.1 — 2026-10-02

- Costs button now displays with visible text on mobile focus controls, matching other toolbar buttons.

## 2.35.0 — 2026-10-03

- The Claude model picker now lists every model the installed Claude CLI offers, under the same names as the CLI's /model picker (Opus 5.5, Fable 5.1, Sonnet 5.5, Opus 4.8, ...), and picks up new models automatically within 10 minutes.
- New Claude conversations default to the CLI's Opus alias, so they follow the newest Opus release without an app update.

## 2.34.0 — 2026-10-02

- Website account usernames now display as readable text instead of being masked as passwords.

## 2.33.7 — 2026-10-02

- Reviewer, model, and effort controls now sit beside the Ask AI composer instead of at the top of Git review.

## 2.33.6 — 2026-10-02

- Git review now opens across nodes without rejecting conversation changes or review requests.

## 2.33.5 — 2026-10-02

- Background tasks now display for the conversation you have open, regardless of which project is selected in the sidebar.

## 2.33.4 — 2026-10-02

- Ask AI in Git review now stays fully visible at the bottom of the dialog on desktop and mobile.

## 2.33.3 — 2026-10-02

- Cluster map now stretches to match the inspector panel height on wider layouts, with both columns filling their panes instead of the map staying at a fixed height.

## 2.33.2 — 2026-10-02

- Send button now responds to double-tap gestures to run conversation commands.

## 2.33.1 — 2026-10-02

- Markdown formatting now renders while the response streams in instead of waiting for the complete message.

## 2.33.0 — 2026-10-02

- Settings > Cluster redesigned with a visual map showing this machine centered, twins above on dashed wires, and clusters around it; click any to inspect its details in a panel with tabs for nodes, sharing, invitations, and settings. Below 640px the map converts to a card grid with the inspector stacking below.
- Renamed "Private Tailscale URL" to "Discoverable URL" in cluster settings.

## 2.32.0 — 2026-10-01

- Code review now displays a loading animation while the reviewer works and restores the previous review when reopening if the files haven't changed.

## 2.31.0 — 2026-10-01

- Added secret account support for OpenAI, Z.AI, Grafana, Datadog, PostgreSQL, MS SQL, and MongoDB with searchable provider selection.

## 2.30.0 — 2026-10-01

- Secret type filtering in Settings now uses a searchable picker instead of fixed buttons.

## 2.28.1 — 2026-10-01

- Git review now syncs with GitHub to fetch pull requests and check status in real time, with fixed route signing for proper authentication.

## 2.28.0 — 2026-10-01

- Git projects now keep local HEAD in sync with pushed commits from other nodes before each turn, so you don't see all files as edited after the old sync tool copies them.

## 2.27.0 — 2026-10-01

- Recent conversations no longer refresh across the cluster when a browser reports activity you already have.
- Replication history no longer grows without limit: old usage and recent-conversation events are pruned every 15 minutes.

## 2.26.1 — 2026-10-01

- The 2.26.0 release could not ship because the app’s offline copy missed the git reviewer options; it now includes them, so 2.26.0’s changes reach every machine with this version.

## 2.26.0 — 2026-10-01

- Skills can now be shared to specific workspaces or conversations, with scope-based access control.
- **Settings → Browser → Profiles** lists the browser profiles on every machine you can reach, with their sites and who has them open. Share a profile with conversations, a project, a workspace, a machine, or a whole cluster; logins stay on the profile's machine and shared conversations elsewhere open it there. A new profile stays with the conversation that created it until you share it, and unshared profiles never appear on other machines.
- Scoped skill and profile shares are stored separately, letting receivers revoke them without affecting cluster or node grants.
- Skills management moved to Settings → Resources with improved layout and controls.
- Resource lists now paginate to fit your screen height instead of scrolling vertically.

## 2.25.1 — 2026-10-01

- Git review runs no longer appear in your conversation history.
- Pipeline jobs without a completed status now show as running instead of passed.

## 2.25.0 — 2026-10-01

- Git diffs now display side-by-side with old and new code in separate columns, including line numbers.
- Git review dialog enlarged to fill most of the screen for better visibility.
- Settings → Git added to configure default reviewer harness, model, and effort; Automatic picks the opposite of the conversation's last harness.

## 2.24.0 — 2026-10-01

- Secret accounts now support Stripe and Cloudflare as providers for managing API keys.

## 2.23.0 — 2026-10-01

- Compare usage across time periods with trend deltas and month/week-to-date analysis.
- Usage dashboard pagination now adapts to screen height for better readability without horizontal scrolling.
- Cluster dropdown and date bucketing now display in your local timezone.
- Added period-based usage tracking and analytics with improved query performance.

## 2.22.0 — 2026-10-01

- Usage dashboard redesigned to fit the window without scrolling: every dimension pages rows now, cluster dropdown is readable, Compare periods tab shows month and week to date against prior periods with trend deltas, pagination adapts to screen height, and dates are bucketed in your local timezone.
- Browser machines have their own **Settings → Browser** tab. Choices made there apply only to that machine and no longer sync to twins; defaults copied from other machines by earlier releases are cleared.
- For a project shared in a cluster, the cluster's default browser machine now wins over a machine's own default, and each machine can replace it for one cluster without affecting other members. Projects in no cluster, or whose clusters have no default, use the machine's own default.
- Cluster default browser machines are set in **Settings → Cluster → Browser machine defaults**.
- Installing or updating downloads the Chromium pinned by Joint Bob's Playwright; a failed download warns instead of aborting the update.

## 2.21.2 — 2026-10-01

- Idle chat sessions are now automatically compacted in the background when detached, improving memory efficiency.

## 2.21.1 — 2026-10-01

- Git review toolbar reorganized into rows for better alignment; shows all pending files when conversation scope is empty, with clarifying message.

## 2.21.0 — 2026-10-01

- Usage dashboard unified all dimensions (projects, conversations, labels, difficulty, models, days) into one responsive table with sidebar grouping and cluster filtering.
- Expanded rows show cost split by model with proportional visualization.
- Daily cost trend sparkline added above the table.
- Pagination now only applies to conversations; other dimensions display all rows on one page.
- Table columns are sortable by cost or name via header buttons.
- Partial costs display with amber markers instead of text notation.
- Token counts are now compact with exact values shown on hover.
- Difficulty sorts numerically (1–10) instead of alphabetically.
- Claude and fork title prefixes now display as badges.
- Cache share and tool errors columns added to usage breakdown.
- Model chart colors now defined for both light and dark themes.

## 2.20.0 — 2026-10-01

- Clusters can now suggest a default browser machine for new conversations, with each member's own choice remaining private to their twin.
- Settings displays the default browser machine with "Use cluster default" as the new baseline, plus one dropdown per cluster showing that cluster's suggested machine.
- Browser default resolution now follows the order: conversation choice, then machine choice, then cluster suggestion if shared, else none.
- Leaked browser defaults from earlier releases are automatically cleaned up unless they came from your own twin.

## 2.19.4 — 2026-09-30

- Costs tables now use the full width, with readable wrapped names, exact numeric values, and labelled mobile rows without nested scrolling.

## 2.19.3 — 2026-10-01

- Conversation listings now load faster by avoiding redundant rescans of recorded transcripts and caching settings lookups.

## 2.19.2 — 2026-09-30

- Costs icon-only restored with C modifier-held shortcut hint and Ctrl+Alt+Shift+C shortcut; missing chart styles restored.

## 2.19.1 — 2026-09-30

- Scheduled tasks can now switch to different agents, creating a new conversation when the harness changes.

## 2.19.0 — 2026-09-30

- Git review can now browse GitHub pull requests and CI pipeline runs directly with comments, approvals, and job logs.

## 2.18.0 — 2026-09-30

- Scheduled tasks can now run on selected days of the week and skip during configured quiet hours.

## 2.17.0 — 2026-09-30

- Notification services can now be shared with selected clusters or trusted twins.
- Usage charts now remain available in the app's offline cache.

## 2.16.0 — 2026-09-30

- Secret accounts can be shared with selected clusters or nodes; recipients get read-only copies that track owner updates.
- Project file action dialog has been restyled for improved usability.

## 2.15.1 — 2026-09-30

- File action buttons now display SVG icons and are reorganized for better mobile and desktop usability.
- Secret accounts can be shared with selected clusters or nodes; recipients get read-only copies that track owner updates.

## 2.15.0 — 2026-09-30

- Skills can now be shared with individual nodes or whole clusters, selected in bulk, and long lists are paginated.
- Conversations idle past 40 days are now automatically deleted to free up storage.
- Empty drafts are automatically cleaned up after 1 hour if owned or 7 days if not yet owned.
- Pinned, ticket, and scheduled conversations are always preserved from automatic deletion.
- Added conversationRetentionDays setting to configure the retention period.

## 2.13.24 — 2026-09-30

- Recent conversations now refresh pinned transcripts from each harness correctly, keeping shared sessions and review status available across nodes.

## 2.13.23 — 2026-09-30

- Added an icon-only Costs entry and configurable Ctrl+Alt+Shift+C shortcut.
- Saved totals remain visible while transcripts refresh in the background.
- Conversation cost tables display 20 rows per page.
- Added visual charts for costs by project, model, and day.
- Claude subscription types are detected automatically, with billed prices explicitly unavailable and manual overrides for unsupported harnesses.

## 2.13.22 — 2026-09-30

- Git Review now orders changed files by importance and marks their priority in the list.
- Conversations shared across nodes stay visible, and pinned transcripts refresh before review state is calculated.
- Requests for browser profiles on offline machines report the outage without falling back to another machine.

## 2.13.21 — 2026-09-30

- Git reviews can focus on agent-reported conversation files and generate ranked, guided comments, with reviewer model and effort selectable.

## 2.13.20 — 2026-09-30

- Restarting nodes no longer fail health checks when peer requests arrive during startup.
- Conversation catalogs now load faster on startup by resuming from saved summaries instead of re-reading every transcript.

## 2.13.19 — 2026-09-30

- Usage imports no longer block listing requests; imports now run in the background to keep the interface responsive.
- Transcript inventory syncing no longer floods the cluster with repeated peer requests; pulling is now rate-limited and peers known to be down are skipped until the next availability check.

## 2.13.18 — 2026-09-29

- Empty conversations created when opening a new chat are now hidden from your conversation list until you type your first message.

## 2.13.17 — 2026-09-29

- Peer polls no longer block when a request is already in-flight, returning cached data instantly instead.

## 2.13.16 — 2026-09-29

- Agent commands no longer show Node.js SQLite experimental warnings in their output.
- The built-in classifier now uses GPT-6 Luna for git tasks, and GPT-5.6 models no longer appear as new Pi choices or automatic routing options.

## 2.13.15 — 2026-09-29

- Lists no longer pause on every refresh for a machine that is stuck but still sending requests, and a machine that comes back shows live data again within a minute.

## 2.13.14 — 2026-09-29

- Cluster listings no longer stall waiting for unavailable nodes—cached data displays while checks continue in the background.
- Fixed the server stalling when processing large backlogs of relayed twin events.

## 2.13.13 — 2026-09-29

- Fixed cluster hub event delivery blocking the event loop when processing large replication backlogs.
- Usage dashboard and listing queries now load faster by using indexed project lookups.
- Conversation listings now cache usage totals and skip re-reading transcripts being actively written until they stop changing.
- Cached harness executable detection and database schema setup to speed up conversation operations.

## 2.13.12 — 2026-09-29

- Fixed clipped Costs dashboard on desktop and mobile with clearer Overview and Harness subscriptions views.
- Subscription prices now belong to a harness; legacy plans remain unassigned until edited.
- Subscription setup remains usable while usage totals load.

## 2.13.11 — 2026-09-29

- `/bob-btw` and forks now work on pinned conversations older than the history window, and the side conversation no longer fails to load with "Unknown conversation harness".

## 2.13.9 — 2026-09-29

- Low-confidence routing now falls back to the harness default model instead of keeping an outdated previous selection.

## 2.13.8 — 2026-09-29

- Fixed the running badge persisting indefinitely when auto-compaction stalls, and prevented reopened sessions from retrying the same compaction in a loop.
- Conversation lists now load faster by stopping unnecessary re-reads of unlisted transcripts for internal sessions.

## 2.13.7 — 2026-09-29

- Conversation lists no longer re-read unlisted transcripts on every refresh, which kept the server busy and made `/bob-btw` slow to open.
- Removed seven leftover sync-repair records so they stay out of conversation history.

## 2.13.6 — 2026-09-29

- Added a configurable subprocess maximum lifetime for agent processes, shell and background tasks, terminals, and command helpers, defaulting to 360 minutes.

## 2.13.5 — 2026-09-29

- Managed skills can now be shared with selected clusters instead of every paired node.
- Received skills cannot be reshared, and removing one preserves local edits and supports explicit reimport.
- Legacy blanket resource synchronization is paused before selective skill sharing starts.

## 2.13.4 — 2026-09-29

- Added an API-equivalent usage dashboard and project and conversation cost badges.
- Added token, model, existing-label, and classifier-difficulty usage breakdowns.
- Added account subscription fees and explicitly manual quota snapshots.
- Preserved reported pricing and usage attribution across conversation forks.

## 2.13.3 — 2026-09-29

- Opening a conversation checks only its execution node, without waiting for unrelated offline peers.
- Recorded single-segment conversations open their own transcript directly instead of scanning the entire project catalog.
- Added private WebSocket attachment timings and reports of loading stages still waiting after ten seconds.

## 2.13.2 — 2026-09-29

- Claude conversation forks now correctly preserve the assistant's usage attribution.

## 2.13.1 — 2026-09-29

- Double-tapping the send button now sends the message instead of hiding the focus controls.

## 2.13.0 — 2026-09-29

- Added a built-in, read-only model selector that routes planning, development, debugging, Git, and CLI work to task-specific Pi and Claude models and can be cloned for customization.

## 2.12.3 — 2026-09-29

- Stopped simultaneous requests from repeatedly parsing the same unchanged Claude transcript.
- Project conversations now appear without waiting for model and harness discovery.
- Added private timing logs that separate project request delays, conversation metadata work, and browser rendering.

## 2.12.2 — 2026-09-28

- Restored mobile double-tap, triple-tap, conversation, note, and draggable focus controls.
- Accepted matching earlier conversation segments from twins without trusting stale session listings.

## 2.12.1 — 2026-09-28

- Give Settings a larger, screen-sized layout with visible navigation and save controls on small screens.
- Open and reopen Settings immediately during slow requests, and load Cluster independently of local harness settings.
- Show loading spinners for clusters and sharing, with a retry action when cluster loading fails.

## 2.12.0 — 2026-09-28

- Project rows now display which clusters they are shared through and the owning node when received from another node.

## 2.11.4 — 2026-09-28

- Browser sign-in handoffs now remain available when their conversation continues from another app node.

## 2.11.3 — 2026-09-28

- Retain fresh transcript discovery when listing scopes change, avoiding stale metadata exposed by Linux file watchers.
- Keep the task-query indexes, faster linked-resource startup checks, and startup performance diagnostics from the preceding candidate.

## 2.11.2 — 2026-09-28

- Keep viewer and background transcript caches separate without repeatedly rescanning the same conversations.
- Index active task and conversation task-history lookups instead of scanning completed jobs on each refresh.
- Skip rehashing already-linked agent resources at startup and log slow startup reconciliation stages.

## 2.11.1 — 2026-09-28

- The service-worker cache now automatically updates when app files change, preventing stale stylesheets from mismatching with updated pages.

## 2.11.0 — 2026-09-28

- Browser sign-in handoffs now follow a conversation when it moves between app nodes.
- Settings and project conversations open without waiting for slower optional or shared data, while background status refreshes share in-flight scans.
- Internal sync-repair runs stay out of conversation lists, and new conversations avoid unnecessary transcript discovery and setup-command titles.
- Fixed the old sync tool folder deletions blocked by generated files and stale conflict copies inside node-local `.git` folders.
- Added private, rotating performance logs for slow requests, session loading, CPU, memory, and event-loop stalls without recording private request or conversation data.
- Service-worker caches now refresh from current shell files instead of retaining stale assets under an unchanged cache name.

## 2.10.0 — 2026-09-28

- HTML project files can now be opened directly in the browser with a sandboxed view that runs scripts safely.

## 2.9.1 — 2026-09-28

- Failed quick note runs now stay separate from pending notes and open their original conversation without resuming or resending the prompt.
- Fixed the missing dropdown arrow and text spacing in mobile settings.

## 2.9.0 — 2026-09-28

- Background sync automatically cleans up the old sync tool conflicts and fixes folder errors, running every five minutes by default.
- Conversations stuck showing running after their agent stopped now clear on their own and move to needs review.
- Background sync can be customized in Settings to use a different harness or turn off automatic checking.

## 2.8.1 — 2026-09-28

- Quick notes now enforce parallel limits per project instead of globally, so notes in different projects can run independently.

## 2.8.0 — 2026-09-28

- Quick notes can now be searched by title or content to quickly find the ones you need.
- Fixed chat bubbles repeating earlier text when followed by tool calls.

## 2.7.2 — 2026-09-28

- The project list now shows a divider between projects and between each node's group of projects.

## 2.7.1 — 2026-09-28

- Conversation machine pickers now show only machines in the project's cluster, preventing access to machines from other clusters.

## 2.7.0 — 2026-09-28

- Quick notes can now be reordered with up and down arrows to control execution sequence.
- Added Skills & tools dialog to browse available skills and MCP servers in conversations and projects, and import skills from local folders.
- Settings section list is now a dropdown on mobile phones.

## 2.6.3 — 2026-09-28

- Claude sub-agent transcripts no longer appear as unlabeled draft conversations.

## 2.6.2 — 2026-09-28

- Transcript synchronization now reuses file hashes when transcripts are unchanged.

## 2.6.1 — 2026-09-28

- Improved performance when listing Kiro sessions by reusing transcript data when files haven't changed.

## 2.6.0 — 2026-09-28

- Agents with authorized credentials can opt out of automatic ordinary sign-in pauses while MFA, CAPTCHA, and human takeover remain protected.
- Quick notes can now be shared with other users and cluster nodes from the note's menu.
- Chat messages now display timestamps in your local timezone.
- Harness readiness status is now available through the API for monitoring agent availability.
- List filter dropdowns now show their selection with improved styling and keyboard navigation.
- Creation gestures (drawing C and N in Focus mode) have been removed; use the creation buttons instead.
- Conversation filters now support selecting multiple statuses and labels simultaneously to show combined results.

## 2.5.3 — 2026-09-28

- Mark all as read in the reviews inbox clears the list at once, shows a spinner while it finishes in the background, and lets you close the dialog and carry on.

## 2.5.2 — 2026-09-28

- Added a Keyboard button to the browser toolbar to help raise the mobile keyboard when it has been dismissed, and improved keyboard input handling for Android devices.

## 2.5.1 — 2026-09-28

- Queue transfers now wait for background tasks to stop instead of failing when work is running in the conversation.

## 2.5.0 — 2026-09-28

- Settings > Cluster now lists your clusters beside the one you open, with each cluster's nodes and what this node shares into it and gets from it.
- Fuzzy search over cluster and node names finds a cluster or node from a few letters.
- Make twin next to a node of a shared cluster sends it a twin request; its owner accepts or declines from a banner or the node's row, with no link to copy.
- Twins can be unpaired or declared lost from the twins section, and nodes outside every cluster can still pair by link.
- Sharing with a cluster is one selection that reaches every member; the per-node sharing picker is gone.
- The project and conversation lists have a Clusters filter: by cluster, only on this node, or from twins for projects, and by where the agent runs for conversations.
- Conversation status filters combine, so Running and Needs review can be shown together.
- The label filter can choose several labels at once.

## 2.4.1 — 2026-09-28

- Running conversations clear after Claude exits or stops reporting activity, and the count updates when the conversation list changes.

## 2.4.0 — 2026-09-27

- Every dropdown now shows its chevron with room beside it; long choices no longer run under the arrow on wide screens.
- The chat toolbar's agent, node, reasoning and model pickers show their dropdown arrow again.
- The project pickers in New conversation and Quick note are searchable dropdowns like the harness pickers in Settings.
- Starting a conversation from an edited quick note no longer refuses with "Save the project change" when the project did not change.

## 2.3.2 — 2026-09-27

- Harness model and provider selectors in Settings now display as closed dropdown buttons showing your selection, opening to a search-enabled list only when needed.

## 2.3.1 — 2026-09-27

- Fixed the release pipeline so versions since 2.1.5 publish again. No behaviour changes.

## 2.3.0 — 2026-09-27

- Nodes can now control terminal access from other cluster members separately for twin nodes (allowed by default) and other nodes (refused by default), with controls in Settings > Terminal access.

## 2.2.0 — 2026-09-27

- Harness model and provider pickers in Settings now use searchable dropdowns instead of free-text fields, with options fetched from each harness's runtime.
- Selected thinking level now updates automatically to match the chosen model.
- Previously saved provider and model selections remain visible even if the harness no longer offers them.

## 2.1.6 — 2026-09-27

- New projects no longer automatically create AGENTS.md. Existing instruction files are left untouched.

## 2.1.5 — 2026-09-27

- Running indicators now appear immediately when you start a conversation instead of delaying up to five seconds.

## 2.1.4 — 2026-09-27

- Website secrets can now be replicated to paired nodes like any other secret. They stay bound to their website on every node and are only used through sign-in fill, never exposed in the shell.

## 2.1.3 — 2026-09-27

- Shared workspaces now display which cluster node they come from, letting you distinguish between workspaces with the same name from different nodes.
- New nodes no longer automatically create default "Personal" and "Work" workspaces; create one in Settings before adding a project.

## 2.1.2 — 2026-09-27

- Twin nodes that receive the same project through both cluster sharing and twin sharing now keep it in one workspace instead of listing it twice.

## 2.1.1 — 2026-09-27

- Conversations now sync transcripts reliably across cluster nodes when background flush and takeover operations overlap.

## 2.1.0 — 2026-09-27

- Running conversations now show a live count badge, so you can see at a glance how many conversations are running across all projects.

## 2.0.4 — 2026-09-27

- Cluster relay events no longer stall when they arrive out of order.
- Shared conversations and transcripts are now properly accessible to all cluster members across harness switches.
- Project pages load faster with optimized polling of scheduled tasks.

## 2.0.3 — 2026-09-27

- Focus mode now applies only to mobile screens; your preference is saved across sessions, but desktops keep the classic layout.

## 2.0.2 — 2026-09-27

- Startup transcript cleanup now covers all harness types and continues even if individual projects encounter errors.

## 2.0.1 — 2026-09-27

- Deleted conversations now remove their transcripts from all paired nodes, with automatic cleanup of leftovers from earlier releases.

## 2.0.0 — 2026-09-27

- Nodes now support unlimited cluster membership, removing the previous five-member limit.
- Cluster sharing is now scoped per cluster; selected projects and workspaces reach cluster members only, while twin sharing remains unchanged.
- Project events now replicate through dual hubs per cluster with origin signatures and relay tracking for improved reliability.
- Added lost machine recovery: declare a paired twin lost to assume ownership, with automatic succession to the next senior member.
- Removed legacy bearer-token pairing authentication and related routes.
- Codex routing now supports the gpt-6-sol model.

## 1.97.2 — 2026-09-26

- Stopping, editing, deleting or viewing history of a scheduled task owned by another node no longer fails with "Runtime resource is not shared with this node".

## 1.97.1 — 2026-09-26

- Fixed transfer of Claude subagent sessions during project synchronization.

## 1.97.0 — 2026-09-26

- Split Cluster settings into collapsible Cluster, This machine, and Browser machines sections.
- Collapsed long project and workspace lists into searchable, counted lists with bounded scrolling and keyboard controls.
- Showed each shared project's owner and authorized recipient nodes, including Twin-only sharing, separately from synchronization readiness.
- Preserved sharing selections and search during background polling while keeping invitation approval updates automatic.

## 1.96.0 — 2026-09-26

- Replaced the cluster selection grid with a dropdown menu for simpler navigation and better keyboard support.
- Added New cluster and Join cluster actions, with forms shown only when needed.
- Separated connection approval, data sharing, and synchronization status, with clearer enable and retry guidance.
- Distinguished cluster-wide project counts from Twin-only sharing and moved technical membership details out of the main workflow.

## 1.95.1 — 2026-09-26

- Fixed native synchronization tests to support the old sync tool version supplied by Ubuntu, retaining isolated test configurations and loopback networking.

## 1.95.0 — 2026-09-26

- Added per-node Twins and Selected sharing controls, explicit consent, Twin badges, live synchronization status, and retry actions.
- Accepting a twin invitation now starts sharing automatically. Existing twins can enable sharing in place, preserving project IDs, local paths, and established ownership.
- Enabled signed project, conversation, task, file, transcript, and eligible credential sharing without legacy bearer peers. Browser profiles, website credentials, and machine-private identities remain local.
- Added whole-workspace selection with future-project enrollment and scope-aware revocation. Removing sharing preserves local project files.
- Fixed scoped task handoff and credential transitions, and added native two-node transfer and browser coverage.

## 1.94.1 — 2026-09-25

- Focus mode tap gestures now skip over the browser viewer, so taps inside the browser no longer trigger unwanted canvas actions.
- Shipped the default models catalog for improved Pi agent runtime configuration.
- Resolved integration conflicts in project selection and focus mode to ensure consistent behavior across quick notes and new conversations.

## 1.94.0 — 2026-09-25

- Added two-factor authentication: set up a time-based code in Settings > Account to require a second factor at sign-in, with recovery codes for backup access.
- You can now revoke login sessions from Settings, signing out other devices running Joint Bob.

## 1.93.1 — 2026-09-25

- Pinned items can now be removed even if their original project or conversation no longer exists.

## 1.93.0 — 2026-09-25

- Pi now defaults to GPT-6 Sol.

## 1.92.4 — 2026-09-25

- Native keyboards in Mobile Focus mode now open immediately in text inputs without gesture delays interfering.

## 1.92.3 — 2026-09-25

- Updated default Pi model to GPT-6 Sol.

## 1.92.2 — 2026-09-25

- Fixed project search in creation dialogs for quick notes and new conversations.

## 1.92.1 — 2026-09-25

- Claude conversations now default to Opus 5.5.
- Fixed project search in creation dialogs when starting conversations and quick notes.

## 1.92.0 — 2026-09-25

- Conversation project picker now supports searching to quickly find your project.

## 1.91.0 — 2026-09-25

- Review count badge now displays inline within the Needs review button.
- The N gesture now recognizes more natural curved and varied strokes for creating notes.

## 1.90.2 — 2026-09-25

- Mobile Focus controls now stay open after model and reasoning changes.
- Routing configuration creation now waits until its defaults are loaded.
- Fixed unrelated project refreshes when a new transcript's file event arrives before its project header is written.

## 1.90.1 — 2026-09-25

- Updated Claude and Pi harnesses now become active immediately while custom executable paths remain untouched.

## 1.90.0 — 2026-09-25

- Mobile Focus mode now uses single-line headers and a colored context percentage that pulses only while working. Tap the project name to view and copy its path; conversation filters live under Project actions.
- Added a new-conversation button beside search. Draw C to create a conversation, draw N to create a note, or tap four times to open Running. Creation dialogs default to the active project and let you choose another. Desktop layouts stay unchanged.

## 1.89.0 — 2026-09-25

- Added conversation commands: auto-run a prompt at conversation start, and submit an end prompt via double-click Send without clearing the draft.

## 1.88.0 — 2026-09-24

- Quick notes can now be scheduled to run at a specific time with configurable concurrent processing limits, including support for image attachments and execution node selection.
- Preserved draft identity when a Pi session is evicted from runtime memory before the first turn.

## 1.87.1 — 2026-09-24

- Protected background shell tasks from termination while their conversation is actively managing them, even when the conversation has received no input or output.

## 1.87.0 — 2026-09-24

- Restyled Focus mode with aligned headers, transparent icon controls, and separate agent and tools submenus.
- Replaced the floating menu symbol with the Joint Bob logo and a live pending-review count across projects.
- Added touch gestures: double-tap hides or restores the floating button without activating a control; triple-tap opens pinnable recent conversations without toggling the button.

## 1.86.1 — 2026-09-24

- Bundled harness updates now install safely without corrupting the update mechanism.

## 1.86.0 — 2026-09-24

- Added automatic updates for agent harnesses, with on-demand trigger available in Settings.

## 1.85.0 — 2026-09-24

- Assistant attribution now displays the classifier's confidence level when routing is active.

## 1.84.0 — 2026-09-24

- Added an experimental Focus interface in Settings with full-page conversations, a fixed composer, and draggable contextual controls. The classic interface remains the default and can be restored at any time.
- Made conversation creation, note creation, pending reviews, and running conversations accessible from every Focus screen. New conversations can target another project without discarding the current draft.

## 1.83.0 — 2026-09-24

- Browser profile selector now groups saved profiles in a collapsible library with clearer explanations, separated from active browser controls. Stopped sessions are archived by default to keep the active list clean.

## 1.82.0 — 2026-09-24

- Browser profiles persist on their owning node and can grant access to selected conversations, multiple projects, or all projects. Each profile's Access panel manages grants and the separate cross-node sharing setting.
- Static browser pages no longer leave the viewer blank. Sign-in panels opened on desktop keep their fullscreen toggle when the window narrows.
- Slow process inspection no longer incorrectly reports that a finished shell command left a background process running.

## 1.81.1 — 2026-09-24

- Background processes in inactive conversations are now stopped automatically after five minutes of no input or output, preventing stalled conversations from holding resources indefinitely.

## 1.81.0 — 2026-09-23

- Routing configurations now display a harness selector so each harness (Claude, Pi, Kiro) can have its own model priority tiers, with Claude Opus 5.5 added as an available option.

## 1.80.0 — 2026-09-23

- Added quick note creation to the projects page for faster note-taking while managing projects.

## 1.79.0 — 2026-09-23

- Quick notes now display alongside conversations in tabbed panels, with notes filterable by project.
- Messages now display which model, harness, and reasoning level produced each reply.
- Classifier edits in Settings now persist correctly when saved.
- Improved cleanup of abandoned background tasks and session maintenance.

## 1.78.0 — 2026-09-23

- Project Notes now has dedicated desktop and mobile navigation, its own shortcut, and a project filter that defaults to the active project.

## 1.77.0 — 2026-09-23

- Quick notes can now be started as full conversations, and the notes section can be toggled open or closed with Ctrl+Alt+/.

## 1.76.1 — 2026-09-23

- The conversation toolbar now splits into two rows on desktop, so the action buttons no longer get squeezed off the right edge.

## 1.76.0 — 2026-09-23

- Routing configurations are now owned and managed independently by each node, with the ability to name and share them with cluster members in Settings → Classifiers.
- Previous cluster-wide routing policies are automatically migrated to locally owned configurations, and offline nodes sync shared configurations when they reconnect.

## 1.75.1 — 2026-09-23

- Assistant responses now display a badge showing the harness, model, and reasoning level that produced each message.
- The board view is now hidden from navigation, keyboard shortcuts, and preferences.

## 1.75.0 — 2026-09-23

- Project quick notes let you save reference information without running agents; press Ctrl+Alt+. to create, edit, and move them between projects.

## 1.74.3 — 2026-09-23

- Linux browser sessions are now more stable, ignoring temporary virtual interface changes that could trigger spurious connection failures.

## 1.74.2 — 2026-09-22

- UI state now reconciles correctly when multiple tabs are open, preventing stale server snapshots from erasing pending pins, reviews, or other recent activity.

## 1.74.1 — 2026-09-22

- Restored support for routing policies saved before classifier descriptions were introduced.

## 1.74.0 — 2026-09-22

- The difficulty classifier now considers recent conversation history when evaluating prompts, not just the current message; context window and evaluation cadence controls moved to the Classifiers settings tab.

## 1.73.0 — 2026-09-22

- Conversations from the review queue now highlight messages newer than your last review.

## 1.72.0 — 2026-09-22

- Model options in automatic routing now require descriptions of the requests they should handle, giving you finer control over when each model is used.

## 1.71.0 — 2026-09-22

- Joining a cluster now requires its routing classifier and receives the cluster policy immediately.
- Nodes keep their previous routing policy when a later classifier is unavailable, with warnings in Cluster settings and affected conversations.

## 1.70.3 — 2026-09-22

- Background tasks now show running tasks first and are filtered to running tasks by default, with options to view all, completed, failed, stopped, or unknown statuses.

## 1.70.2 — 2026-09-22

- Routing policy changes from non-leader cluster nodes are now forwarded to the leader for processing.

## 1.70.1 — 2026-09-21

- Automatic routing now restricts model selection to approved tiers and allows the difficulty classifier to decline routing when no configured level is a good fit.

## 1.70.0 — 2026-09-21

- Routing setup is now organized by function: level-to-model pairs live in each harness's tab in Settings > Harnesses, and classifier configuration moved to a new Classifiers tab where you can add free-text calibration describing what easy and hard work looks like on your projects.
- Classifier calibration context is now embedded as structured instructions in every scoring question.
- The conversation model picker displays your active classifier choice under Bob auto mode; updating classifier settings is restricted to cluster leaders.

## 1.69.0 — 2026-09-21

- Conversations now automatically route prompts to appropriate models based on difficulty, with adaptive mapping and pre-filled defaults for cost, standard, and capable options.
- Routing policies are managed in Settings and replicate across cluster nodes, with automatic fallback if classification fails.
- Switch to manual routing by selecting a specific model or reasoning level; choose 'Bob auto' to resume automatic selection.
- TypeSafe classifier now reads from TYPESAFE_AI_API_KEY instead of TYPESAFE_API_KEY.

## 1.68.6 — 2026-09-21

- Phone sign-in now uses popup mode only, preventing UI overlap and allowing Escape to dismiss.

## 1.68.5 — 2026-09-21

- Live stream on phones now performs reliably during scrolling by skipping frames when behind and reducing capture frequency.

## 1.68.4 — 2026-09-21

- Touch dragging on the mobile browser viewer is now smoother, accumulating scroll deltas and flushing them about ten times a second instead of flooding the connection.

## 1.68.3 — 2026-09-21

- Touch scrolling on the browser viewer no longer floods the socket with commands, preventing dropped input and connection failures when dragging on mobile.

## 1.68.2 — 2026-09-20

- Claude failures now show the specific reason instead of a generic message.

## 1.68.1 — 2026-09-20

- Phone keyboard now stays open while commands are running, so you can keep typing without the keyboard closing and reopening.

## 1.68.0 — 2026-09-20

- Phone sign-in now opens full screen and responds to keyboard visibility, keeping the form readable when typing on phones.

## 1.67.5 — 2026-09-20

- Sign-in pages on phones now retry the page-size request if it fails, preventing the page from staying desktop-sized when a service restart or network blip blocks the initial attempt.

## 1.67.4 — 2026-09-20

- Sign-in pages now properly transfer control when reconnecting through a different app node, preventing you from getting stuck as a spectator unable to input or dismiss.

## 1.67.3 — 2026-09-20

- Sign-in pages on phones now display at phone dimensions when resuming control of a handoff.

## 1.67.2 — 2026-09-20

- Phones can now scroll the remote browser page with one-finger touch drags.

## 1.67.1 — 2026-09-20

- Claude 5 models now correctly report their 1M context window in the usage gauge instead of showing 200k.

## 1.67.0 — 2026-09-20

- Sign-in pages on narrow screens now display at phone dimensions with mobile-optimized layout and readability, returning to desktop size when sign-in completes.

## 1.66.0 — 2026-09-20

- The conversation sign-in panel now shows only the site name, actions, and page itself, with session context and helper controls hidden until full screen.

## 1.65.0 — 2026-09-20

- Moved "Mark done" action to the conversation menu for easier access on phones.

## 1.64.2 — 2026-09-20

- App shell cache was refreshed to ensure users receive the latest assets instead of stale browser-cached versions.

## 1.64.1 — 2026-09-20

- The conversation sign-in panel gained a Full screen button: it hides the app around the browser view so a phone keyboard leaves room to see and type into the page. Escape steps back to the inline panel first, then dismisses.

## 1.64.0 — 2026-09-20

- Website secret accounts can now be created from every scope picker (workspace, project, and conversation), appear ticked in the setup wizard, and can be managed from a conversation's row menu.
- Automatic sign-in no longer shows redundant popups when a stored credential exists for either the browser's destination or the authentication form's origin.

## 1.63.2 — 2026-09-20

- The conversation browser no longer stretches the remote page image past its real size on wide screens, keeping the viewer sharp and fully visible instead of a blurry magnified slice.

## 1.63.1 — 2026-09-20

- Browser sign-in now automatically resumes the paused conversation, allowing the agent to continue the task without a manual "continue" message.
- Fixed mobile input zoom on focus by preventing scaling and setting appropriate font sizes for form fields.

## 1.63.0 — 2026-09-19

- Secret accounts can now be created straight from a project's Secret accounts dialog; such accounts belong to that project only, never replicate to other nodes, and are removed with the project.

## 1.62.1 — 2026-09-19

- Stopped browser sessions can now be removed individually or cleared all at once.
- Browser viewer closes when searching conversations.
- Fixed header layout: page title no longer clips and buttons align correctly.

## 1.62.0 — 2026-09-19

- Settings > Attachments option now digests uploaded images and screenshots into descriptions that agents receive instead of raw bytes.
- Failed or silent harness turns are now recorded and displayed as persistent error messages in conversations.

## 1.61.0 — 2026-09-19

- Scheduled tasks dialog now displays a loading indicator while fetching tasks.

## 1.60.2 — 2026-09-19

- Kiro harness now correctly starts force-queued prompts when the previous turn is still initializing.

## 1.60.1 — 2026-09-19

- Automatically generated conversation summaries are now hidden from the chat history when context is compacted.

## 1.60.0 — 2026-09-19

- Removed auto-reply draft and approval features from browser monitors.

## 1.59.2 — 2026-09-19

- Added breathing room between the pin button and the actions menu on project and conversation rows.

## 1.59.1 — 2026-09-19

- Browser sign-in now works on phones: tapping the remote page opens the on-screen keyboard, and the sign-in panel hands you control automatically instead of waiting for a Take control click.

## 1.59.0 — 2026-09-19

- Nodes can now belong to multiple independent clusters with selective project sharing, automatic twin pairing for full data synchronization, per-cluster auto-share settings, and a visual cluster management canvas in Settings.

## 1.58.1 — 2026-09-19

- Queued prompts that fail to start now show the harness's reason on the bubble instead of staying silently pending.

## 1.58.0 — 2026-09-19

- Shell commands now run to completion instead of timing out after five seconds; timeout is configurable per node in Settings > Shell commands.
- Background tasks no longer generate automatic conversation follow-ups when finished.
- Long-running tasks appear in the tasks panel with persistent output during execution; short commands remain hidden.
- Processes spawned by shell commands are now tracked and stoppable from the Tasks panel.

## 1.57.4 — 2026-09-18

- Sessions now show "Background tasks running" when work continues without a model turn, separately from "Running" during active responses.
- Conversations keep background tasks visible across harness switches and cluster nodes, so switching agents or machines no longer hides ongoing work.

## 1.57.3 — 2026-09-18

- Claude now automatically trusts workspace directories when spawned, so project-level settings are honored without manual trust dialogs.
- Fixed composer shortcut badge to appear in the correct position.
- Fixed repository state that could cause broken dependencies on fresh clones.

## 1.57.2 — 2026-09-18

- Kiro conversations no longer stop mid-turn when the agent delegates work to a sub-agent.
- A failed automatic compaction is tried once per turn instead of every few seconds, so it no longer holds up the conversation or floods the log.
- A background-task wake-up that fails or is interrupted by a restart no longer stalls the conversation for good: it is never replayed, later wake-ups still arrive, and the failure now shows in the conversation.

## 1.57.1 — 2026-09-18

- Updates that change the supervisor itself no longer fail with `Installation failed with status 1`; the node installs them as a maintenance activation and restarts the supervisor onto its new components.
- Mobile agent picker now displays each agent as a logo with its name on one line, making the list more compact.
- Conversation name now shows in the chat header instead of a generic fallback label.
- Mobile chat toolbar now keeps model, reasoning, and tasks on one row with tasks shown as an icon.

## 1.57.0 — 2026-09-18

- Browser login forms now appear as a panel beside your chat instead of a popup, sharing the space with the manual browser viewer.
- Browser conversations now detect visible login forms and automatically open a persistent sign-in panel so you can authenticate while agent automation pauses.
- A pending sign-in request now survives a service restart, so you can finish authenticating after the browser reconnects.

## 1.56.1 — 2026-09-18

- Fixed spurious sign-in prompts when accessing git panels across clustered nodes with mismatched versions.

## 1.56.0 — 2026-09-18

- Added a project-level Git review panel to view repository status, diffs, and commit history within project workspaces.
- Ask AI to explain git changes; review discussions persist for 7 days.

## 1.55.0 — 2026-09-18

- Added a Git panel where you can browse the working tree, commit history, and ask AI to explain code changes—explanations are saved for 7 days and can be referenced in follow-ups.

## 1.54.0 — 2026-09-18

- Added website accounts to store structured login credentials that agents can fill automatically at bound origins.

## 1.53.6 — 2026-09-18

- Conversations kept visible by recent activity can now be marked as reviewed, even when they fall outside the listing cap.

## 1.53.5 — 2026-09-18

- Claude transcripts now preserve tool results as separate messages, keeping them in the order the agent spoke.

## 1.53.4 — 2026-09-17

- Terminal output from completed background tasks is now marked as acknowledged, preventing duplicate follow-up prompts.

## 1.53.3 — 2026-09-18

- Kiro transcripts now preserve tool results as separate messages, matching the live stream layout and correctly showing failed tools on reload.

## 1.53.2 — 2026-09-17

- Conversations now recover reliably across machines by matching session identity, even when direct paths become stale.

## 1.53.1 — 2026-09-17

- Sessions now recover by ID even when their saved path becomes unavailable, enabling portable workspaces across multiple machines.

## 1.53.0 — 2026-09-17

- Agents can now automatically fill website login forms using credentials attached to your conversation.
- Holding the shortcut modifiers now shows the message box its own key, so you can jump straight to typing without the mouse.

## 1.52.3 — 2026-09-17

- Pressing Escape now closes the by-the-way side panel.
- By-the-way chat now stays within its dialog boundaries.

## 1.52.2 — 2026-09-17

- Fixed profile leases not being released when idle sessions expire.

## 1.52.1 — 2026-09-17

- Browser sessions now safely close after two hours of inactivity, releasing Chrome resources while keeping their saved login profiles available for explicit reopen.

## 1.52.0 — 2026-09-17

- Website login credentials can now be bound to authorized origins for improved security.
- Updated the cached app shell so existing installations load the new website credential settings.

## 1.51.0 — 2026-09-17

- Long-running agent shell commands continue in Tasks without restarting; short commands finish inline and stay out of task history.
- Tasks stay scoped to their originating conversation, with output and stop controls preserved across ordinary app upgrades.
- Internal completion prompts and routine follow-ups stay out of chat, including after reloads.
- Fixed stale task views when switching conversations and database lock errors when updating conversation review state.

## 1.50.1 — 2026-09-17

- Widened the driven browser viewport to standard laptop dimensions, preventing websites from collapsing into narrow columns.

## 1.50.0 — 2026-09-17

- Added temporary by-the-way chats for exploring ideas in an isolated side panel without affecting your main conversation.
- Scheduled task failures now retry at the next run time by default; you can optionally pause the schedule to review failed runs instead.

## 1.49.0 — 2026-09-17

- Added `/bob-btw` command to open a temporary isolated conversation in a side panel for exploring ideas without affecting the main chat.
- Scheduled tasks now retry after failure by default and can optionally be configured to pause for review instead.

## 1.48.1 — 2026-09-17

- Picked images now preview as thumbnails in the composer chip, and empty conversations show a helpful message instead of blank task panes.

## 1.48.0 — 2026-09-17

- Moved keyboard shortcut badges below controls so button labels stay readable, and added U and Z shortcuts for background tasks and files panel.
- Fixed goal completion markers appearing at the end of assistant responses.
- Secured remote file explorer API endpoints with authentication.

## 1.47.0 — 2026-09-17

- Redesigned project files as a familiar file explorer with breadcrumbs, file-type icons, aligned columns, compact rows, and icon actions.

## 1.46.0 — 2026-09-17

- Added a project file explorer for navigating, opening, and managing files in your workspace, plus optimized background task display and improved supervisor resource efficiency.
- Scheduled task transcripts now collapse to show only final reports, while your own messages stay fully visible so you can see the complete conversation thread.

## 1.45.0 — 2026-09-17

- Added a project file explorer for opening, copying, and deleting files from the active conversation.
- Reworked background tasks with a compact live-output panel, hidden internal completion prompts, and stricter guidance so ordinary shell commands stay foregrounded.
- Lowered supervised background-job priority, reduced duplicate transcript watchers, and reset context usage after Claude compaction.

## 1.44.0 — 2026-09-17

- Added Kiro as a new agent option for starting conversations, with icon buttons on desktop and a choice dialog on mobile.

## 1.43.1 — 2026-09-17

- Kiro sessions no longer rewrite their history when reconfigured with unchanged settings.

## 1.43.0 — 2026-09-17

- ntfy services can now be shared with paired nodes, and a default service can be selected when several are configured.

## 1.42.2 — 2026-09-17

- Scheduled tasks that share a conversation now queue their prompts with their model and reasoning instead of reconfiguring the live session, so coinciding schedules no longer fail with "session is busy".

## 1.42.1 — 2026-09-17

- Force-start button now shows a spinner while sending and prevents accidental repeated clicks.

## 1.42.0 — 2026-09-16

- Agents can now send notifications to ntfy servers you've configured.
- Force-starting a queued prompt after canceling a turn no longer shows the canceled turn's error in the chat.

## 1.41.0 — 2026-09-16

- Added a Tasks panel with live output, status, history, and stop controls across nodes. Finished tasks queue an automatic follow-up in their original conversation, even without an open browser.
- Preserved local conversation history paths when syncing the same agent session across nodes.
- Reopened stale agent sessions before dispatching queued messages and automatic follow-ups.
- Kept the classification filter compact on desktop and full-width on mobile.

## 1.40.1 — 2026-09-16

- Notification preferences for review alerts and ntfy publishing now follow conversations across cluster nodes when ownership transfers.

## 1.40.0 — 2026-09-16

- Keyboard shortcut badges now appear only when you hold the command modifiers, overlaying the buttons rather than taking up toolbar space.

## 1.39.0 — 2026-09-16

- The open conversation now offers a "Conversation actions" button in the toolbar with the same menu as its row, so you can mark it done, set up ntfy publishing, or fork it without leaving the chat.

## 1.38.0 — 2026-09-16

- Conversations can now be marked done to hide them from the active list; a "Show done" toggle reveals them when needed.

## 1.37.1 — 2026-09-16

- Keyboard shortcut labels now display consistently on all platforms.

## 1.37.0 — 2026-09-16

- Review notifications can now also publish to ntfy. Define ntfy servers (URL plus optional access token, encrypted at rest) once in Settings → Notifications, then pick "Publish reviews to ntfy" from any conversation's menu and name a topic. The push carries the conversation title, the reply preview, and a tap-through link, and it works from whichever cluster node runs the conversation.

## 1.36.1 — 2026-09-16

- API responses now prevent browser cache retention, ensuring stale conversation data doesn't persist across sessions.
- The old sync tool no longer syncs per-clone metadata across cluster nodes, reducing churn on shared folders.

## 1.36.0 — 2026-09-16

- Conversations can now run toward specific objectives with `/bob-goal`, continuing autonomously until the work is complete, blocked, or cancelled; goal state syncs across cluster nodes.

## 1.35.0 — 2026-09-16

- Canvas shortcuts are now unified: every command uses Control+Option (Control+Alt on Windows/Linux) plus a unique key.
- Button badges now show only the key that distinguishes each shortcut, keeping the toolbar cleaner.
- Existing keymaps are automatically rebuilt to match the new unified shortcut scheme.
- Toolbar and panel controls now display with button styling for improved visual clarity.

## 1.34.3 — 2026-09-16

- Review push notifications now show a short preview of the agent's last reply, so the lock screen says what the conversation is about instead of a generic "tap to open" line.

## 1.34.2 — 2026-09-16

- Chat history now filters out internal Claude system messages that previously appeared in transcripts.

## 1.34.1 — 2026-09-16

- Scheduled conversations now display a streamlined transcript showing only the final report from each turn, hiding intermediate thinking and tool activity.

## 1.34.0 — 2026-09-16

- Message timestamps display in your local time zone on every chat bubble.
- Delivery receipts on your messages show when the agent has received them.
- Read status syncs across your devices through your account settings.

## 1.33.2 — 2026-09-16

- Push notifications now reach iPhones: Apple's push service rejected every send with 403 BadJwtToken because the VAPID contact was the fake address mailto:joint-bob@localhost. The contact is now the project's real URL.

## 1.33.1 — 2026-09-16

- Browser session list now updates automatically when new sessions are created, without requiring a page reload.

## 1.33.0 — 2026-09-16

- Background tasks now run independently across conversation turns on installed Linux and macOS with automatic app lifecycle management.

## 1.32.9 — 2026-09-15

- Unblocked the release pipeline: a stale UI test still asserted the pre-1.32.6 agent-switch behavior and failed every release build since 1.32.5.

## 1.32.8 — 2026-09-15

- The "Take Ownership" button now resets properly when switching nodes after completing a conversation takeover.

## 1.32.7 — 2026-09-15

- Phone push notifications now work across cluster nodes: the mesh route that replicates phone subscriptions between machines was rejecting peer credentials with 401, so subscriptions never left the node they were created on.

## 1.32.6 — 2026-09-15

- Conversations now reopen correctly from Recents after switching between agents.
- Conversations maintain their identity when switching agents mid-chat.
- Large browser transcripts are now bounded to prevent memory bloat.
- Settings now includes reload-safe client diagnostics for troubleshooting connection problems.

## 1.32.5 — 2026-09-15

- Empty conversations now switch nodes silently instead of showing an ownership prompt.

## 1.32.4 — 2026-09-15

- Scheduled task edits and pauses now apply on the next execution, keeping the current run uninterrupted.

## 1.32.3 — 2026-09-15

- Fixed conversations that kept refreshing forever after a restart because child agent runs whose dashboard had died were still counted as running. Such runs are now retired at startup, with the reason recorded on each task.

## 1.32.2 — 2026-09-15

- Fixed the conversation list failing to render when it contained a Kiro conversation; Kiro conversations now show their own mark and colour.
- Failed updates now record which file could not be downloaded and the underlying network error, instead of only "fetch failed".
- Release checks that cannot reach GitHub now say why.

## 1.32.1 — 2026-09-15

- Conversations now automatically transfer ownership to the local node when the owner goes offline.

## 1.32.0 — 2026-09-15

- Conversations now compact automatically between messages when context usage reaches a configured threshold on this node.

## 1.31.9 — 2026-09-15

- Scheduled tasks now run even when peer nodes are temporarily unavailable.

## 1.31.8 — 2026-09-15

- Review notifications that couldn't reach any device are now retried instead of silently failing.

## 1.31.7 — 2026-09-15

- Scheduled Pi tasks now apply model and reasoning together, fixing GLM-5.3-Flash runs with low reasoning.
- Push notification subscriptions now replicate across nodes, including expired endpoint cleanup.

## 1.31.6 — 2026-09-15

- Fixed lost Claude tasks that could accumulate in conversations and cause stale message references.

## 1.31.5 — 2026-09-14

- Mobile chat toolbar now includes a button to access running conversations.
- Fixed classification filter width to align with the search input above it.

## 1.31.4 — 2026-09-15

- Queued prompts now have a "Force start" button to stop the current turn and run the selected message immediately.
- Queued prompts now resume correctly after app recovery or disconnections.

## 1.31.3 — 2026-09-15

- Pi conversations now ignore saved tools that aren't available on the current node when reconnecting.

## 1.31.2 — 2026-09-15

- Fixed prompt recall dropping queued prompts when reconnecting to a conversation.

## 1.31.1 — 2026-09-14

- Prompt recall now works after reloading the page or switching conversations.

## 1.31.0 — 2026-09-14

- Interactive browser commands now run ahead of waiting monitor scans. Operations already running finish first.
- Browser monitors can retain separate scan progress for each conversation without advancing unfinished scans.
- Added backend storage and APIs for reply batches, draft editing, and approval decisions. Automated drafting, sending, live messaging connectors, and the approvals interface are not available yet; approving a stored draft does not send it.
- Rule activation excludes older messages, and rule or monitor changes invalidate pending draft authority. Previously enabled rules are paused during upgrade and require explicit reactivation.

## 1.30.6 — 2026-09-14

- Fixed app updates hanging indefinitely when sessions refuse to stop during shutdown.

## 1.30.5 — 2026-09-14

- Kiro model lists now refresh directly from the native CLI before the first message, without requiring a conversation or app restart.

## 1.30.4 — 2026-09-14

- Handoff notifications now indicate when transcripts are truncated and where to find the full conversation history.

## 1.30.3 — 2026-09-14

- Fixed Pi conversations from getting stuck in a reconnect loop.

## 1.30.2 — 2026-09-14

- Enabled opening conversations from other execution nodes by resolving stale home directory paths to the local node's filesystem.
- Fixed update recovery to run conversations in parallel, preventing one failing conversation from blocking queue resumption in others.

## 1.30.1 — 2026-09-14

- Fixed queued messages to properly resume after app recovery from updates.

## 1.30.0 — 2026-09-14

- Added Kiro CLI conversations alongside Pi and Claude, with streaming replies, tools, model controls, cancellation, compaction, and context-copy forks.
- Added harness-specific defaults and configuration controls across conversations, tickets, and scheduled tasks.
- Preserved queued messages and conversation context when switching harnesses or restarting the app.
- Added per-conversation review notification preferences and harness-aware labels throughout the workspace.
- Verified authenticated Kiro resume and streaming on macOS. Kiro must be installed and authenticated separately on each execution node; authenticated cross-node validation is still pending.

## 1.29.5 — 2026-09-14

- Scheduled tasks now wait safely in an active conversation, support custom hourly intervals, and allow thinking or effort selection with the harness-default model.

## 1.29.4 — 2026-09-14

- New conversations now appear in the session list promptly by reading only appended transcript data instead of re-parsing entire files.

## 1.29.3 — 2026-09-14

- Conversations no longer stay marked running when a restarted agent dashboard has lost old runs. Those runs show failed tracking with completion unknown, preserving recorded output and finished task results. Temporary dashboard outages still retain running status.

## 1.29.2 — 2026-09-14

- Queued messages now start running correctly after stopping a turn with active queues.

## 1.29.1 — 2026-09-13

- Improved performance when opening conversations by streamlining direct session lookups and filtering transcript watch notifications to relevant projects only.

## 1.29.0 — 2026-09-13

- Added an Automations dialog for read-only browser monitors, with previews, activity history, and check intervals starting at 10 seconds.
- Added account-checked browser reassignment and automatic pauses for human control. Checks cover the configured visible target; AI replies and mail/chat connectors are not included.

## 1.28.0 — 2026-09-13

- Scheduled tasks can now specify which model and reasoning level to use when running.

## 1.27.0 — 2026-09-13

- Conversation lists now skip old transcript summaries, reducing startup and refresh work on nodes with large histories.
- Settings now controls the history window in days; pinned, recent, and directly opened older conversations remain available.

## 1.26.0 — 2026-09-13

- Queued messages can now be reordered and merged before sending.

## 1.25.1 — 2026-09-13

- Restored pause, resume, and Run now controls for scheduled tasks.

## 1.25.0 — 2026-09-13

- Messages with image attachments now display as expandable thumbnails in the chat transcript.

## 1.24.5 — 2026-09-13

- Fixed the schedule dialog layout with improved visual hierarchy and mobile responsiveness.

## 1.24.4 — 2026-09-12

- Moved Stop browser into the viewer header, separate from Close viewer. Account and profile controls now align, machine settings collapse, and closed profiles have a Reopen browser button.

## 1.24.3 — 2026-09-12

- Added `/reload` command for Pi to refresh skill definitions and prompt templates without restarting the conversation.

## 1.24.2 — 2026-09-12

- Fixed classification filter width to stay within its panel and auto-focused message input when opening drafts.

## 1.24.1 — 2026-09-12

- Restored terminal functionality in Safari.

## 1.24.0 — 2026-09-12

- Added WhatsApp browser triage skill for managing groups.
- Fixed markdown rendering to support right-to-left languages like Hebrew and Arabic.

## 1.23.1 — 2026-09-12

- Terminal now recovers gracefully when opened after a service worker update, loading dependencies on demand.

## 1.23.0 — 2026-09-12

- Refreshed app cache to ensure latest assets load on next browser visit.
- Conversation list now provides direct access to running work without leaving the chats panel.
- Queued messages now stay visually below active replies until they're sent, maintaining proper message order in the transcript.
- Browser viewer now remains open when expanding side panels for projects or conversations.

## 1.22.2 — 2026-09-12

- Fixed new conversation wizard steps to display in a consistent horizontal layout.

## 1.22.1 — 2026-09-12

- Sub-agent run lines now start folded away by default when conversations fan out to multiple agents, keeping the conversation visible and uncovering them only when you click the toggle.

## 1.22.0 — 2026-09-12

- Added a default browser machine in Settings, with conversation and browser-session overrides independent of where the agent runs.
- Added persistent Chrome profiles on macOS and Ubuntu, multiple accounts per conversation, and preserved human control across service restarts. Sites can still expire logins.
- Moved browser login data into native profiles on their owner machine. Joint Bob does not encrypt these files; use disk encryption to protect them.
- Fixed forked conversations sometimes appearing as drafts when discovered during transcript refresh.

## 1.21.0 — 2026-09-12

- New conversation setup is now a step-by-step wizard: name first, then optionally classify, then choose the node. Keyboard navigation lets you use Enter to walk forward and Cmd/Ctrl+Enter to start immediately.
- Sub-agent task lines can now be collapsed behind a toggle button when conversations fan out to multiple agents, keeping action buttons visible and reducing visual clutter.

## 1.20.3 — 2026-09-12

- All five conversation filters now fit in a single row.

## 1.20.2 — 2026-09-12

- Keyboard shortcuts now control browser (Ctrl+Alt+B) and scheduled tasks (Ctrl+Alt+S) from the chat toolbar.
- Running conversations now have one entry point in the Projects pane instead of duplicate buttons in conversation views.
- Removed the Safeguards on/off indicator from the chat toolbar.

## 1.20.1 — 2026-09-12

- Automated test suites can now launch native Chrome and Playwright instances when using isolated test environments and synthetic test accounts.

## 1.20.0 — 2026-09-12

- Conversation classifications can now be changed from the conversation's row menu, syncing across paired nodes even after the conversation starts.
- Added per-harness conversation defaults in Settings to configure the model and thinking level for new Pi and Claude conversations.
- Forking a conversation now works while it is running, creating an independent copy from the completed history without stopping the source.

## 1.19.1 — 2026-09-11

- Fixed conversations staying marked as Running after work finished on another node, even when no agent dashboard was available.

## 1.19.0 — 2026-09-11

- Added hourly, daily, and weekly scheduled prompts with timezone and execution-node selection. Project schedules create fresh conversations; conversation schedules append after automatically transferring ownership when idle.
- Added scheduled-task management and a dedicated Cron conversation filter, with run history, pause/resume, and safeguards against duplicate or overlapping runs.

## 1.18.1 — 2026-09-11

- Parent conversations now stay marked as running and prevent premature cleanup while background child agents are still working, whether spawned from Pi's multi-agent orchestration or Claude's native task system.

## 1.18.0 — 2026-09-11

- Conversations can now be forked from the session menu with history, settings, and labels preserved. Independent copies have an `[F]` name prefix.

## 1.17.2 — 2026-09-10

- Fixed updates panel to enable peer updates when the current node is already at the latest version, and auto-reload the page when the local node restarts after an update.

## 1.17.1 — 2026-09-10

- Attached credentials now refresh automatically before each message, so changes to secret accounts, rotations, and removals take effect on the next message without restarting the conversation.

## 1.17.0 — 2026-09-10

- Added conversation labels to tag discussions with predefined or custom classifications, and a filter to show conversations by label.

## 1.16.1 — 2026-09-10

- Fixed updates hanging while agents stopped, including Claude processes that had already exited or ignored termination.
- Refused updates when tools could not be confirmed stopped, preserving interrupted work for recovery without restarting over live tools.
- Kept the running installation untouched when update preparation failed and showed the server's reason in installer logs.

## 1.16.0 — 2026-09-10

- Added an Ubuntu browser executor for conversations across the cluster, with localhost traffic routed to the app's node.
- Added live browser viewing and manual control, tabs, popups, uploads, and downloads. Closing a viewer leaves its browser running.
- Added encrypted saved-login snapshots while keeping each conversation's cookies and storage separate.
- Kept the same browser when switching between Pi and Claude, and added browser CLI access to interactive, automated, and recovered agent runs.
- Kept Escape inside full-screen terminal programs instead of closing the embedded terminal.

## 1.15.0 — 2026-09-10

- Added a running conversations button to the mobile conversations list and chat toolbar for quicker access to active sessions.

## 1.14.1 — 2026-09-10

- Fixed conversation ownership takeover timing out when another node is offline. Ownership is saved locally and replicated when the node reconnects.

## 1.14.0 — 2026-09-09

- Queued messages can now select a different harness (Claude or Pi) from the conversation, with available models filtered by the selected harness.

## 1.13.1 — 2026-09-09

- Fixed Claude conversations failing authentication checks when Claude was already logged in through the command line.

## 1.13.0 — 2026-09-09

- Installer now prevents concurrent installations with OS-level locking and safely restores the previous version if updates fail, without reinstalling dependencies.
- Pi coding agent sessions now show their running state and are excluded from the review queue while active.
- Conversation action buttons now stay aligned inside the card when sub-agent tasks extend below it.
- Chat toolbar controls, action labels, and shortcut badges now line up on shared rows.
- Queued messages can now use different models and reasoning levels; settings persist across reconnections.

## 1.12.2 — 2026-09-08

- Escape now closes the recent conversations dialog.
- Shortcut numbers are centered in session and project cards.
- Settings Harnesses tab displays as one column with improved tab styling.

## 1.12.1 — 2026-09-08

- Shortcut numbers in session and project cards are now properly centered.
- Settings Harnesses tab now displays as one column instead of splitting, with improved tab styling for Harnesses and Secrets sections.

## 1.12.0 — 2026-09-08

- Keyboard shortcuts are now visible alongside action buttons, and new shortcuts added for app navigation, chat controls, and canvas operations.

## 1.11.0 — 2026-09-08

- Chat toolbar was streamlined by moving running conversations to the projects panel.
- Sub-agent conversations now collapse under their parent, are excluded from review counts, and can be expanded individually.

## 1.10.0 — 2026-09-08

- Claude sub-agent sessions now appear as read-only child sessions within your conversation list, showing task instructions and outputs.
- Node name and URL changes now reach every connected node as soon as they are saved.
- Project panel action buttons now sit in their own row below the title for clearer layout.

## 1.9.0 — 2026-09-08

- Header buttons show their assigned shortcut, and digits 1–9 and 0 select the first ten rows in picker dialogs.
- Shortcuts can use two-stroke sequences such as Control-Space followed by Backslash, without allowing prefix conflicts.
- Queued Claude messages can be edited or cancelled before they run; cancelled message attachments are removed.
- Leaving a cluster now requires reachable peers and removes their devices from Joint Bob's the old sync tool folders.
- Settings adds secret-provider filters, separate Pi and Claude path tabs, resource folder pickers, and password changes.
- The project header gives its controls a separate row and puts Board beside the global conversation controls.
- Test processes reject production data paths, including symlinks to `~/.joint-bob`.

## 1.8.0 — 2026-09-07

- Customize keyboard shortcuts for any canvas or app command in Settings—record your preferred key combination instead of using preset leaders.
- Canvas splits now have dedicated shortcuts: Ctrl+Backslash splits right, Ctrl+Minus splits below.
- Conversations reliably open on any cluster node, even when other nodes are temporarily offline.
- Spotlight search navigates to workspace windows, settings tabs, and recent conversations.
- Settings tabs reorganized into a vertical sidebar on wide screens for easier access to all configuration sections.
- Recent conversations dialog now focuses on the search field automatically when opened.
- View all running conversations across your projects in one place with quick navigation to any live conversation.
- Changelog no longer shows internal hook runs, keeping it focused on user-visible changes.

## 1.7.0 — 2026-09-07

- Search workspace shortcuts using a new spotlight interface
- Customize keyboard shortcuts from workspace settings
- Chat now displays a floating jump-to-bottom button with auto-follow
- Nodes can check for and install application updates from Settings

## 1.6.0 — 2026-09-06

- Handoff messages are now shorter when conversations continue across components
- Newly created conversations now appear immediately in your recent conversations list
- Conversation filter buttons now display visual icons for All, Running, Needs review, and Reviewed states
- Canvas now uses recursive tmux-style splits with draggable dividers and reorderable multi-page layouts to keep panes organized
- Canvas conversations can now be filtered by project and arranged by name, recent activity, or creation date
- Terminal-style keyboard shortcuts now control canvas panes: Ctrl+Space to split or close, and ⌘⇧V to return to the previous view
- Files now open in the dialog editor with aligned split panes instead of opening in a new tab
- Conversations can now switch between Claude and Pi mid-chat while staying as one unified conversation with a visible handoff marker
- Cluster settings now show each connected node's name, address, and connection status
- Claude session titles now display your actual prompt intent instead of framework scaffolding
- Engine settings now validate custom runtime paths and show detected defaults before saving
- Pinned conversations remain pinned across harness switches with full transcript history preserved

## 1.5.0 — 2026-09-06

- Recent conversations now sync across cluster nodes and merge concurrent opens correctly
- Settings and configurations now accept custom directories for agent skills, prompts, rules, and plugins
- Shared agent resources now sync across cluster nodes
- Tickets can now skip directly to Done without requiring implementation phases
- Done ticket conversations now preserve with an option to continue work in a new chat
- Ticket conversation buttons now appear in the correct layout order in session lists
- Task handoffs now preserve conversation ownership across cluster nodes
- Conversation row buttons on phones no longer sit flush against each other
- The workspace settings tab is now labeled "Workspaces" instead of "Projects"
- Unhandled server errors are now logged for better debugging

## 1.4.1 — 2026-09-05

- Symlinked skill directories are now discovered and loaded alongside regular directories
- Ticket handoffs now wait visibly for both nodes to finish synchronizing and continue automatically when ready
- Volatile test artifacts no longer enter ticket workspaces or the old sync tool scans
- Notifications now stay above the mobile composer and duplicate messages no longer stack

## 1.4.0 — 2026-09-05

- Tasks now support file and image attachments that persist in the workspace and are included when agents take over the work
- Ticket conversations now correctly open from the board button even when another conversation was previously open
- Task conversations now preserve session identifiers when routed to remote cluster nodes

## 1.3.1 — 2026-09-04

- Secret accounts attached to workspaces now reject duplicate variable names when syncing across nodes

## 1.3.0 — 2026-09-04

- Canvas panes now resize in both dimensions with visible drag handles and support configurable keyboard shortcuts to jump between conversations
- Harness adapters are now automatically discovered and registered
- Harness conversations now sync across all cluster nodes
- Conversations and projects can now be pinned directly from list rows
- Ticket conversations are marked in the chat and can jump to their tickets
- Claude sessions now support compaction commands and tool selection configuration
- Task descriptions now support up to 20,000 characters
- Secret account changes now instantly replicate to all cluster nodes on save
- Ticket management is now consolidated into projects
- Conversation titles now correctly persist in chat headers after renaming
- App automatically refreshes when deployed while the browser window is open
- Server stability improved with better database lock handling and the old sync tool startup retry logic

## 1.2.1 — 2026-09-03

- Remote conversations can now be switched to a local node and taken over reliably with proper ownership settlement across the cluster
- Selected projects and conversations are now more visually prominent with borders and updated highlighting in their sidebars

## 1.2.0 — 2026-09-03

- Canvas panes can now be resized horizontally and rows vertically to customize the layout
- Completed tickets can now merge their workspace changes back into the project with conflict resolution
- Conversations now continue on another node through ownership transfer via the lock banner, replacing the removed 'Continue on' button; takeover now fails safely if the transcript hasn't synchronized
- Conversations linked to board tickets now appear marked in the conversations list with a button to jump into the ticket
- Chat now follows newest messages while reading at the bottom and keeps scroll position when scrolling up
- Pinning is now a quick action on conversations and projects instead of only in the overflow menu
- Task descriptions can now be up to 20,000 characters
- Tool selection and transcript compaction are now available for Claude conversations
- Secret accounts marked for replication now sync immediately when saved
- Chat header keeps conversation names renamed in Joint Bob instead of reverting to auto-generated names, panel headers are consistently sized, and skill descriptions display correctly
- Recent conversations now appear once in the recents dialog even when resumed on different nodes
- Database locks no longer crash the node, node startup no longer gets stuck when the old sync tool's API port binding is delayed, and deleted conversations no longer cause crashes when reconnected

## 1.1.1 — 2026-09-02

- Chat toolbar actions now display correctly on desktop instead of being clipped from the panel edge

## 1.1.0 — 2026-09-02

- Terminal now opens in a ticket's working folder when a ticket is active
- Terminal maintains its mode during socket routing to remote nodes

## 1.0.0 — 2026-09-02

- Canvas panes now fill their row width equally and rows fill the canvas height equally, eliminating empty space
- Text files and source code now display with syntax highlighting when viewed, not just markdown
- Fixed text selection colors in the editor to be readable
- Fixed vim mode indicator in the toolbar
- Older canvas layouts are automatically normalized to the new grid format

## 0.8.0 — 2026-09-01

- Prompts typed while Claude is running now persist across reloads and reconnects
- Markdown files now preview in a sidebar instead of rendering in-place
- The View page is now centered with improved readability
- Pinned conversations now display their own unpin button
- Canvas rows are now resizable with draggable height separators
- Canvas panes are individually resizable by width within their row
- Failed multi-agent task runs now display why the worker failed
- Canvas keyboard shortcuts now work correctly across concurrent nodes and focus mode changes

## 0.7.0 — 2026-09-01

- Restructured README with setup options table and added automated agent installation guide to npm package
- Positioned Canvas button on project search bar for more compact layout
- Recents dialog now refreshes activity times across all projects when opened

## 0.6.0 — 2026-09-01

- Added a context usage gauge in the chat header showing how full the model's context window is for both harnesses

## 0.5.0 — 2026-09-01

- Arranged conversations in persistent rows on the canvas instead of hierarchical splits
- Styled assistant responses as cards matching user message bubbles
- Markdown files now show rendered text with a toggle to view raw source
- Enabled starting new conversations from canvas panes
- Fixed project files displaying in the viewer by serving the correct content type

## 0.4.2 — 2026-09-01

- Moved the Canvas launcher below the project search with an accent colour and a grid icon
- Fixed a lone canvas pane filling only half the canvas area

## 0.4.1 — 2026-09-01

- Added a desktop Canvas view showing up to eight existing conversations side by side in resizable, swappable panes
- Reused each conversation's exact session in every pane and persisted the layout per node through preferences

## 0.4.0 — 2026-09-01

- Added one-time cluster join links that any existing member can generate
- Replaced manual node URLs and permanent pairing tokens in Settings with a paste-and-join flow

## 0.3.8 — 2026-09-01

- Fixed conversation scrolling resisting upward movement when off-screen messages changed from estimated to real heights

## 0.3.7 — 2026-09-01

- Added a shared indexed conversation catalog with targeted Pi and Claude transcript refreshes
- Made conversation connection reuse catalog lookups and defer model loading until the socket is ready
- Showed newly created conversations immediately while their transcript is being created

## 0.3.6 — 2026-08-31

- Kept new Pi and Claude conversations attached to their original session across reconnects before the first transcript is written
- Listed transcript-free conversations immediately and replaced them with the real transcript without duplication
- Added live worker, reviewer, and watcher status beneath conversations that launch child agents

## 0.3.5 — 2026-08-31

- Fixed the collapsed projects and conversations panels staying full width instead of shrinking to their rail
- Made the panel collapse buttons visible with an outlined, centred chevron icon

## 0.3.4 — 2026-08-31

- Fixed upward scrolling during a streamed response being pulled back toward the newest message

## 0.3.3 — 2026-08-31

- Fixed startup remaining on the splash screen after the workspace migration left UI controls unbound
- Added a post-deployment smoke check for the release, application shell, JavaScript syntax, and UI element bindings

## 0.3.2 — 2026-08-31

- Fixed the terminal dialog failing to open because the fit addon constructor lives under the addon's namespace
- Fixed viewing or editing a file on a paired node returning Unauthorized after that node rotated its cluster credential
- Fixed choppy chat scrolling while assistant replies stream in

## 0.3.1 — 2026-08-31

- Fixed node installation failing due to attempt to load a removed internal module.

## 0.3.0 — 2026-08-31

- Replaced GitHub credential groups with ordinary secret accounts; the push token is now a normal GH_TOKEN variable
- Scoped secret accounts to workspace, project, and conversation, resolving most-specific-first per variable name
- Renamed project types to workspaces across the UI, the API, and the database
- Migrated existing GitHub credential groups and per-project overrides into secret accounts on first start, one way and once per node
- Made gh and git push always authenticate as the same identity
- Added a per-account switch for replicating a secret account to paired nodes
- Chose a conversation's secret accounts in the new-conversation dialog
- Fixed secret assignments surviving a project merge, a project delete, and a workspace delete

## 0.2.0 — 2026-08-30

- Added a Changelog tab in Settings listing the last ten released versions
- Showed the semantic version in the app menu instead of a Git commit hash
- Opened a "What's new" dialog once after an update, listing that release's changes
- Added an embedded terminal, a file editor, and composer commands to the chat surface
- Nested child conversations under the conversation that started them
- Added a cross-project review inbox with a live badge and notifications
- Added scoped runtime secret accounts with brand icons and a provider picker
- Allowed taking ownership of a Claude conversation from another node
- Resumed active sessions automatically after a service update
- Read conversation recency from transcript events instead of file timestamps
- Synced project colours across nodes

## 0.1.1 — 2026-08-23

- Embedded the commit identity in release archives

## 0.1.0 — 2026-08-23

- First public release
