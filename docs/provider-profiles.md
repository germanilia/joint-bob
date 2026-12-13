# Subscription profiles

Joint Bob supports multiple node-local Claude subscription logins, native Codex profiles, ChatGPT logins through Pi's OpenAI Codex provider, Pi provider sign-ins, and Kiro accounts that sign in with an API key or AWS IAM Identity Center.

## Add a profile

Open Settings → Connections. It has three tabs: **Profiles**, **Pools**, and **Assignments**. On **Profiles**, pick the provider tab (Claude, ChatGPT, Pi, or Kiro), name the profile, add it, then sign in. A Kiro profile asks how it signs in: **AWS IAM Identity Center** needs its start URL and AWS region; **API key** needs nothing more until you choose **Sign in** and paste the key. Joint Bob checks the key with Kiro before saving it, so a mistyped key is refused and never looks signed in. The saved key stays in a private file in the profile's folder on this node (never in the profile record, a twin, the relay or a command line) and reaches Kiro only as `KIRO_API_KEY` in its environment. **Sign out** deletes it. The OAuth flow opens the provider's sign-in page or shows a device code. Complete it in the browser, then return to Joint Bob. Logins never go through the relay.

Joint Bob includes the Experiential Labs extension in its Pi runtime. No separate Pi installation or package setup is needed. Add a **Pi** profile in Connections, choose **Experiential Labs**, and enter your API key in the sign-in prompt. Joint Bob discovers the chat models available to that profile; search for `explabs` in the Pi model picker. Sign in separately on each execution node.

Kiro sign-ins stay on the node where they were made. A Kiro profile can join a pool on that node and, like the others, be shared for automation. A node whose conversations run in separate operating-system accounts runs a Kiro profile only in its owner's account.

Each profile card shows its sign-in state: **Signed in on this node**, **Using the sign-in on <twin>**, **Not signed in**, or **Sign-in unavailable**. The state is checked when the card is shown and again with **Check status**.

## Twins

Your twins receive your profiles (name, provider, sharing state) and every default, workspace, project and conversation choice automatically, and the newest edit wins. Deleting a profile on one twin deletes it on the others, along with their own sign-ins for it. A member's profiles never go to the administrator's twins, and profile events never go to a cluster or to a node you only visited.

A sign-in stays on the node where you signed in. A twin without its own sign-in for a profile asks the twin that has one for a short-lived access token over the signed, end-to-end encrypted machine channel. The lending twin refreshes the login under its own lock and sends only the access token; the refresh token never leaves it. Two machines therefore never rotate the same login and sign each other out. The borrowing twin keeps the token in memory until ten minutes before it expires.

The lending twin must be online when the borrowing twin starts a turn and its token has run out. If no twin can lend one, the turn stops with a sign-in error and no other account is used. Signing in on a twin as well gives that twin its own independent login, which it uses first.

## Ownership and sharing

Each profile belongs to the Joint Bob account that created it. Only that account can manage sign-in, sign-out, deletion, or sharing. The owner ID, provider, label, creation time, and sharing state are stored on this node. This is current ownership metadata, not a historical usage audit log.

Profiles start private. The owner can choose **Share for automation** to make a profile selectable by every user on this node for scheduled tasks, webhooks, and automatic replies. Sharing takes nothing from the owner: they keep using the profile in their own conversations, selections and pools, and a pool member can be shared. Other users never get it for interactive turns. Making the profile private revokes other users' automation access immediately at the next execution check.

## Select a profile

On **Assignments**, **Pool assignments** comes first. Choose **Add pool assignment**, pick where the pool applies (everywhere, a workspace, the projects shared through one cluster or relay group, one project, or one conversation), and pick the pool. No provider is chosen: the pool covers every provider its profiles use, so one assignment serves them all. Remove it to go back to the next matching choice. Below it, pick a provider tab to choose the profile that **every conversation** on that provider uses, and use **Add exception** there for a single profile in a workspace, cluster, project, or conversation. Remove an exception to go back to the next matching choice. Each change is saved when you confirm it. A **Cluster** pool assignment made on the cluster manager grants that pool to every cluster member for shared projects. Other choices belong to **you**, not the project owner, even on a shared project. Assigning your profile to a workspace, project, or conversation never shares the profile with another user. Queued human turns retain their author's identity when another user's connection drains the queue.

The most specific saved choice wins:

1. Conversation
2. Project
3. Cluster (any cluster or relay group the project is shared through)
4. Workspace
5. Your default

A [mandatory cluster pool](#mandatory-cluster-pools) beats all of these for projects shared through that cluster, independently of transport. A project shared through two clusters with different cluster choices stops with an error naming the conflict; keep one cluster choice or add a project exception.

Choose the first option as the default, or remove an exception, to clear a choice at that level. When nothing is chosen at any level and you have exactly one profile for the provider, shared or not, that profile is used; the default picker shows it as **Automatic**. With two or more, none is guessed. To run on this machine's own sign-in while you have profiles, choose **This machine's own sign-in** (Claude and ChatGPT only), as the default or as an exception: it uses no profile at that level, and it stops the automatic single-profile default there. Only the node administrator can run on the machine's own sign-in; members are asked to select their own profile. A Pi profile holds several providers, so a single Pi profile is used only for turns whose provider it holds. Members without an applicable subscription profile must select their own profile for their own turns; they cannot fall through to the node administrator's subscription there. Their automations can: see [Automation assignments](#automation-assignments). Existing administrator/node configuration remains available for legacy unassigned node work. A choice that points at a profile that no longer exists is marked in red as unavailable and must be changed before your next turn.

The selection takes effect on the next turn. An already-running turn keeps its existing account. Switching a conversation can send its prior transcript to a different provider account, so Joint Bob asks for confirmation before saving the selection.

## Subscription pools and failover

A subscription pool groups profiles you own, including ones you shared for automation. On the **Pools** tab, choose **New pool**, arrange its members in failover order, and choose the model to use after switching to each provider the pool holds; a mixed-provider pool requires one. Pool selectors are searchable wherever a profile can be chosen. **Test failover** on a pool card is local to the page: marking a member unavailable changes neither saved pool data nor real provider quotas.

For a turn, Joint Bob tries profiles from the current provider first, preserving the pool order within each provider. Pi can switch providers; after a switch it uses the configured classifier mapping for the current difficulty when available, otherwise that provider's pool fallback model. The turn keeps its reasoning effort when that model offers it, else it runs at the nearest effort the model does offer, the next higher one first: Claude Opus 5.5 and GPT-6.1 Sol have no "off". Automatic model routing with a pool tries the models whose provider a pool member holds before the others. Claude Code stays on Claude, and Kiro cannot use pools.

A retry is allowed only for a recognized subscription quota, authentication, or availability failure before any assistant output or tool execution. The failed attempt is rolled back before the next candidate runs. Generic failures, user cancellation, or failures after output/tool start are returned without retry; no attempt falls back to ambient credentials or a different account. Quota availability is simulated only for that turn and does not disable a member on later turns.

Deleting a pool clears its personal and shared cluster assignments. The affected scopes fall back to the next matching choice. The pool's profiles and sign-ins stay intact. Automations pinned to the deleted pool switch to another compatible pool owned by their creator, or pause if none is available.

## Cluster assignments and relay

On the cluster manager, assigning a pool to a **Cluster** under **Connections → Assignments** publishes a shared pool rule for every cluster member, including human and automated turns. It grants use of the pool without copying profiles or credentials. Removing that assignment removes the shared rule. Members see inherited assignments even when they have no local profile or pool. Provider badges on the Assignments tab count pool coverage as well as individual profile choices; they do not count signed-in accounts.

An individual profile's **Cluster** exception remains personal: it syncs to your twins and applies on your machines only. Defaults, workspace, project and conversation pool assignments also remain personal. A shared cluster pool takes priority over these choices.

### Mandatory cluster pools

On the cluster manager, use **Connections → Assignments → Add pool assignment → Cluster**, or open **Settings → Cluster → Policy & pools** and select a mandatory pool. This works for ordinary clusters as well as relay groups; **Settings → Relay → Pools** remains available for a relay's own group. The requirement follows the project's saved cluster shares, not the relay carrying traffic. It overrides personal, machine, workspace, project, conversation and pinned automation choices without editing those choices. The one exception is an automation set to a pool available for automations: see [Pools for automations](#pools-for-automations).

To use a pool hosted on another member, its owner first grants access under **Pools hosted here** on that machine. The manager can then select the granted pool. A host can grant one pool to several clusters and revoke each grant independently. Naming a pool is not authorization. Removing a grant stops future provider requests while leaving the mandatory assignment in place, so work fails visibly instead of falling back to a personal account.

A machine that is not signed in to an agent also runs on the pool of a cluster or relay group it belongs to for projects that are not shared through it, so a machine added to a relay needs no credentials of its own. The first such cluster by ID is used. A machine with its own sign-in, and a person who has any profile of their own or a choice for the turn, keep using those.

If several applicable clusters mandate pools, the turn selects the first by cluster ID and keeps that selection for the turn. Failover stays within that pool. Unsupported harnesses stop rather than bypassing the requirement. Pi profiles run only on their credential host; Claude and ChatGPT model requests can be proxied from other members.

Credentials remain at the selected host, even if a member has another sign-in for the same profile. Members receive signed, non-secret manifests and loopback proxy placeholders. The host checks its own grant, current pool membership and manager authorization for each proxied request. Only provider model routes are forwarded, never sign-in or account routes; access and refresh tokens are not sent to cluster consumers. A disconnected transport does not remove the requirement, and an unreachable or unauthorized host does not restore ambient credentials.

See [Cluster agent policy](cluster-agent-policy.md) for restrictions, source inheritance, Guardian and summary policy.

## Automation assignments

Schedules, webhooks, and automatic replies have a **Run with profile** dropdown. **Use my current profile** is the default and resolves the creator's personal conversation → project → cluster → workspace → default selection for the turn's provider when it runs. When that finds no profile or pool, the run uses a pool of this node's administrator: the pool they chose for a cluster the project is shared through (or for its project, workspace or as their default), else their first pool holding the turn's provider. Only with no such pool does it fail or, for the administrator, use the machine's own sign-in. An explicit profile assignment remains pinned until edited unless a cluster mandates a pool, and can refer to the creator's private profile or any shared automation profile on this node.

### Pools for automations

An automation's **Run with pool** offers only pools available for automations: a pool marked with **Use for automations** on its card, or a pool holding at least one profile shared for automation. Marking a pool makes every profile in it count as shared for automation, so every user on this node can assign those profiles to automations; they still never get them for interactive turns. **Stop automations** removes the mark, and an automation still set to that pool stops at its next run with a reason, unless one of its profiles is shared for automation.

A mandatory cluster pool still decides for conversations. An automation set to a pool available for automations runs on that pool instead, also in a project whose cluster mandates another pool, and never moves to the cluster pool's accounts: an agent the pool has no member for runs as if no pool were chosen. An automation without a pool of its own, or with a standalone profile, still follows the cluster pool. When a machine first starts a version with this mark, the pools its automations and their automatic replies already use are marked, and the mark is sent to twins.

The creator and assignment are stored server-side and carried through queued execution. Access, provider compatibility, and execution-node identity are checked again at run time. Deletion, revoked sharing, unavailable login, or a mismatched provider fails visibly rather than using another account. Incoming webhook payloads cannot replace the stored creator or assignment.

## Pi authentication

Pi uses only app-configured profiles and pools, including model listing, session startup and scheduled execution. It never reads or refreshes native Pi sign-ins or falls back to ambient provider keys or account overrides in `models.json`. Without an applicable app login, a turn fails instead of using a machine account. The legacy machine-sign-in choice does not authorize native credentials for Pi.

Scheduled controller sockets open without preparing browser history. The agent keeps its conversation context; a long-running monitor does not need to send its old reports to its own scheduler before accepting the next prompt.

## Token refresh and removal

Claude refresh authority is the installed Pi SDK's node-local private auth file (provider `anthropic`), not Claude CLI's native credential store. First access migrates legacy credentials through private owner-runtime IPC under a serialized migration gate, saves the canonical credential, then removes native refresh-token copies. An existing canonical store, including a signed-out store, is never reseeded from legacy credentials.

Each Claude turn receives only the selected short-lived access token in `CLAUDE_CODE_OAUTH_TOKEN`, after competing authentication is scrubbed. Its fresh, credential-free config directory and transcript link belong to the project's execution OS runtime; tools never move to the profile owner's runtime. Refresh credentials remain service-private (0700 directories, 0600 files). Pi's auth-file lock serializes refresh with a minimum remaining token lifetime. Missing or revoked selected credentials fail without another account fallback. Login, status, and logout use this same canonical authority.

A crashed migration writer leaves a fail-closed `.authority-lock` directory beside its auth file. An administrator may remove that lock only after stopping the node service and confirming no writer remains.

For native Codex, open **Connections → Profiles → OpenAI Codex**, add a named profile and sign in with ChatGPT. Add it to a pool, then select the pool under **Assignments**. Each profile has its own local `CODEX_HOME`. The machine sign-in remains separate. Native Codex turns use only native Codex members, even when the pool also contains ChatGPT via Pi. Switching accounts starts a new native thread with the conversation history.

ChatGPT via Pi credentials stay in a separate private auth file for each profile. Pi refreshes tokens through its OAuth provider under the SDK auth-file lock. Concurrent requests therefore share the rotated refresh token rather than refreshing separate stale copies.

If a provider has revoked a login, that profile's turn stops with a sign-in error. Joint Bob never silently switches to another profile or a provider API key. Sign out or sign in again on that node from Settings → Connections.

Claude transcripts continue using the configured session directory. Subscription profile directories share that transcript directory by link, so account selection does not fork or move conversation history. Local credentials remain outside the synchronized transcript tree.
