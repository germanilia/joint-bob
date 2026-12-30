# AI-DLC for a company: from people's flows to a plan with milestones

## Intent

AI-DLC today plans and builds software. The person also goes into companies to understand how they work and how AI fits in. That happens in a room with several people, many not technical (CEO, CFO, operations, logistics).

This adds a second choice at AI-DLC setup. Each persona describes the flows of their domain and what they need. Each flow becomes a request, like a feature request. The requests are joined into one solution, a **company brain plus automations**, and the output is a **plan with milestones** for getting there. The software flow does not change.

## What success looks like

The person leaves the room with a plan the CEO can follow, and everyone in it recognises their own work:

- what each department does today, and where time or information gets lost
- how flows cross departments. Example: purchasing cannot know how much equipment to buy without knowing how much customers ordered
- what the company brain has to know, and which automations use it
- what has to change in roles or handovers, which no software solves
- milestones in order, with what each delivers and depends on

## Goals

1. A choice between **Build software** and **Assessment** when AI-DLC is set up, for a new or existing project.
2. Personas and flows of the person's own: ready-made ones to start from, which can be renamed, edited, removed and added to. Several flows per persona.
3. Sessions that work with several non-technical people at once.
4. One joined plan, not a list per department.

## Non-goals

- Building the solution. No code, automations, webhooks, CI, accounts or tools.
- Starting builds from the plan automatically. A request is written so that it can later be given to the **Build software** flow as its starting text.
- AWS's AI-DLC files and version handling in this choice. AWS's intake asks about one software product to build. Joint Bob gives the session its own instructions, which keep AWS's good habits: every statement has a source, contradictions are checked, "not known yet" is always an allowed answer, and a person approves each part. AWS's framework comes in when a request is built later.
- A realtime voice model that talks in the meeting. Listening turns speech into text at each pause, and a normal model offers the questions.
- Slide or Word export. The conversation can be asked for it.
- Work across several projects of a workspace.

## Anti-goals (it has failed if)

- the CFO is asked something in software language
- the AI invents a flow, a number or an answer nobody gave
- one person's account silently replaces another's
- the plan is one disconnected tool per department
- milestones have no order, dependencies or visible result

## Choosing

The first screen of AI-DLC setup asks what the project is for. The choice is made when the project is first set up and is not switched later (builder's call), so nothing already running has to be taken down. **Manage this conversation with AI-DLC** follows it. These sessions run in the project folder, with no worktree, so each sees what earlier ones wrote.

## Setup steps

1. **About the company** (optional). Free text: what the company does, why now, who will be there, what hurts. The System AI model reads it and fills in the next steps; the person sees what it changed. The text itself is not saved.
2. **People.** Ready-made personas: CEO, CFO, Operations, Logistics, Sales, Purchasing. Each has a title and what to ask them about. All editable; add your own.
3. **Flows** (optional; sessions can discover them). Each persona can have several, with a name and a description in their own words. Ready-made examples: order to delivery, purchasing and stock, month-end closing. A flow can involve other people too.
4. **Plan.** The language the plan is written in.
5. **Review and save.** Shows the files to be written. In a Git repository, a **Commit to Git** checkbox is offered, off at first.

## A session

Starting one asks who is in the room (personas, with names if wanted), which flows to cover (or let the session find them), and anything to know first. The first message is sent by itself. The work has four stages, and a session continues where the last one stopped:

1. **Listen.** One question at a time, saying who it is for, in the plain words of their work. For each flow: how it runs today, where it hurts, what they need, what they get from and give to others. "Is there another flow?" before moving on. Each flow is read back and confirmed by its person.
2. **Connect.** Links flows across departments, finds missing handovers and what several flows share. When accounts differ, shows both and asks the room; if unsettled, keeps both as an open question.
3. **Requests.** Each flow becomes a request: who asked, today, the need, what done looks like for them, dependencies, rough value and effort. Shared parts become requests of their own. Needs that software cannot meet become organisational changes.
4. **Plan.** Joins the requests into the company brain and its automations, then proposes milestones. The room changes and approves them.

Unknowns become open questions, and absent personas get a list of questions. The session speaks the language people answer in.

## What it produces

A visible `assessment/` folder in the project:

- `plan.md`, the document to present: summary; departments today; how flows connect and where they break; the target solution (what the company brain knows and where that comes from, who asks it what, which automations act on it and what a person approves); organisational changes; milestones (order, what each delivers, for whom, dependencies, how to tell it is reached); open questions
- `flows/<name>.md` and `requests/<name>.md` with the detail
- `sessions/<date>.md`: who was there and what was said, by whom

No money, time or date figures unless someone gave them, and then with who gave them. Later sessions read these files first, update them, and say when something learned earlier turns out to be wrong.

## Constraints

- Software setups already committed, and machines on an older Joint Bob version, must keep working. These settings go in their own file (proposed: `.aidlc/assessment.json`), not into `.aidlc/config.json`, whose format is strict.
- The files hold what named people said about their work. They live in the project folder and reach every machine the project is shared with; the review step says so. They are committed only when **Commit to Git** is ticked: settings when saved, `assessment/` at the end of each session. Commits are local, hold only these files, and are never pushed. The choice can be changed later.

## Left to the builder

Exact wording, field layout, the ready-made persona questions and example flows, and file formats.

## As built (2.435.0)

The choice is called **Assessment**. Settings are in `.aidlc/assessment.json`, the session rules in `.aidlc/assessment-guide.md`, the output in `assessment/`. Listening is included, is optional and is started by the person. The session also sorts flows into connected and stand-alone, and asks about data, permissions and communication. Where this note differs from the above, this section and the code are right.
