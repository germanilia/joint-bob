# Joint Bob

Joint Bob is a private web workspace for running Pi, Claude, and Kiro coding agents from a computer or phone. It can manage projects on one machine, or join any number of clusters of machines and share chosen projects with each of them.

Joint Bob runs as your OS user. Application files live in `~/.local/share/joint-bob/app`, and node-local state lives in `~/.joint-bob`.

Want an AI coding agent to perform the installation? Give it [agents_readme.md](agents_readme.md).

## Requirements

- macOS or Linux with `launchd` or user `systemd`, or Windows 10 (build 19041 or later) or Windows 11 with WSL 2 (see [Install on Windows](#install-on-windows))
- An Intel/AMD 64-bit or ARM64 machine
- `curl`, `tar`, `perl` for OS-level installer locking, and internet access during installation
- A non-root user account
- Accounts for each of Pi, Claude, and Kiro that you want to use
- Tailscale or another private HTTPS network for multi-node operation

The installer provides pinned versions of Node.js, Pi, and Claude Code. You do not need to install them first. Files move between machines through Joint Bob's built-in file sync, which needs no installation and no account. Tailscale is optional and has its own account and installation if you choose to use it.

## Choose a setup

Pick the smallest setup that fits your use case:

| Setup | Tailscale | Access method | Cluster support |
| --- | --- | --- | --- |
| One local computer | No | `http://127.0.0.1:8787` | No |
| One remote computer or EC2 instance | No | SSH tunnel | No |
| One remote computer or EC2 instance | Yes | Tailscale Serve HTTPS | Optional later |
| Multiple computers, including EC2 | Yes | Tailscale Serve HTTPS on every node | Yes, recommended |
| Multiple computers without Tailscale | No | Your private network and trusted HTTPS reverse proxy on every node | Yes |
| Multiple computers through a Joint Bob relay | No | One machine with a public HTTPS address relays for the others; phones use `https://<name>.<relay-domain>` | Yes |
| Temporary EC2 smoke test | No | Operator-restricted self-signed HTTPS | Test only |

For one local node, install and use the local URL. For a remote node without Tailscale, keep port `8787` closed to the network and use an SSH tunnel. A cluster needs a stable HTTPS origin for every node. Changes travel through two hubs per cluster, but handing a conversation or ticket to another machine calls it directly, so every node of a cluster should reach every other node.

## Install a node

Run this as the user who will run Joint Bob. Do not use `sudo`:

```bash
curl -fsSL https://raw.githubusercontent.com/germanilia/joint-bob/main/scripts/install.sh | bash
```

One command can install and, when Tailscale is already signed in, configure Serve and verify health:

```bash
curl -fsSL https://raw.githubusercontent.com/germanilia/joint-bob/main/scripts/bootstrap.sh | bash
```

The installer downloads the latest GitHub release, verifies its SHA-256 checksum, installs dependencies, and creates a native user service.

It also registers a node-local Pi extension to report terminal activity to the app. After upgrading, run `/reload` in existing Pi terminals or restart them to load it. Active turns, including long-running tools and automatic retries, stay out of pending reviews until Pi settles. If a terminal crashes, its running heartbeat expires after 30 seconds. Terminals started with extensions disabled cannot report their activity.

When installation finishes:

1. Open the local URL printed by the installer, normally `http://127.0.0.1:8787/`.
2. Create the administrator account in the browser.
3. Authenticate Pi and Claude as the same OS user that installed Joint Bob:

   ```bash
   ~/.local/share/joint-bob/app/node_modules/.bin/pi
   ~/.local/share/joint-bob/app/node_modules/.bin/claude
   ```

4. In Joint Bob, open **Settings > Projects** and choose a **Joint Bob home folder** before creating or importing projects.

If Joint Bob is installed on a remote machine, use Tailscale Serve as described below or open an SSH tunnel before creating the administrator:

```bash
ssh -L 8787:127.0.0.1:8787 <ssh-host>
```

Then open `http://127.0.0.1:8787/` on your computer.

### Account MFA

Open **Settings > Account > Multi-factor authentication** to add an authenticator to your own login. Confirm your current password, enter the setup key in an offline TOTP authenticator, then confirm its six-digit code. Save the ten single-use recovery codes before closing setup. No external identity provider, email, SMS service, or online authenticator account is needed.

MFA is optional and stays on that account on that node. Existing accounts keep password-only login until setup is confirmed. Other nodes require separate enrollment. Setup keys are encrypted with the node's existing secret key in `~/.joint-bob`; SQLite stores only hashes of recovery codes. Neither belongs to the agent Secrets system or replicates to peers.

After enabling MFA, sign in with your password and a fresh authenticator code, or one unused recovery code if the authenticator is unavailable. Codes expire every 30 seconds and cannot be reused, including the code used to confirm setup. Keep the node and authenticator clocks correct. Password proofs expire after five minutes, and five failed MFA attempts block further attempts for 15 minutes, including across restarts.

Use **Manage MFA** to replace recovery codes or disable MFA. Both require your password and a fresh authenticator or recovery code. Enabling, disabling, or replacing recovery codes signs out your other sessions on that node. If you lose both the authenticator and all recovery codes, there is no password-only web bypass. MFA protects human sign-in, not machine or agent capabilities, and does not replace the private-network deployment requirement.

### Pi version and updates

Pi conversations run on the app-managed Pi harness in `~/.joint-bob/harnesses/pi`, not on the Pi bundled with the Joint Bob release, so a Pi update reaches conversations without a Joint Bob update. The daily harness update, and **Update harnesses now** in **Settings > Updates**, install the newest Pi there only after it passes Joint Bob's check: it must load, offer models and open an agent session in a throwaway folder. A Pi release Joint Bob cannot run never replaces the working one.

Each Pi version runs from its own frozen copy in `~/.joint-bob/pi-sdk/<version>`, made the first time Joint Bob starts with that version (about 160 MB, a few seconds). Pi loads parts of itself on first use, so running straight from the harness folder would mix two versions once the next update replaced it. A newly installed Pi therefore takes effect after a restart: an installed node restarts itself once no conversation turn is running, the same way a release update does, and a turn that starts meanwhile resumes afterwards.

If the managed harness is missing (a new node before its first harness update) or its Pi cannot load, Pi conversations use the Pi bundled with the release. **Settings > Updates** shows which Pi conversations run on, why it fell back, and any newer Pi waiting for the restart. Pi workers for other people's OS accounts run the server's copy when they can read it, and the bundled Pi otherwise.

Packages installed with `pi install` and sign-ins saved with `/login` live in the Pi configuration folder (**Settings > Harnesses > Pi**), separately on each machine.

### Kiro setup

Kiro is not installed by the Joint Bob installer. Install the official Kiro CLI separately on every execution node, then authenticate it as the OS user that runs Joint Bob:

```bash
~/.local/bin/kiro-cli login
```

Repeat login on every node that will execute Kiro. In **Settings > Harnesses > Kiro**, configure the executable, configuration path, and session root for that node. `KIRO_HOME` defaults to `~/.kiro`; the session root defaults to `~/.kiro/sessions` and must be exactly `<configPath>/sessions`. Kiro's native CLI and ACP sessions live under `<configPath>/sessions/cli`. Joint Bob owns alias transcripts under `<configPath>/sessions/joint-bob`. The configured session root is synchronized, including both alias transcripts and native session state needed for resume. Authentication, configuration, and generated agent profiles remain node-local.

Joint Bob generates a unique node-local Kiro agent profile for each conversation. Browser policy, environment guidance, and secret-account descriptions are injected into that profile, but secret values are supplied through the process environment and are not written into its instructions. A Kiro profile in **Settings → Connections** can sign in with a Kiro API key instead of `kiro-cli login`: the key is verified, kept in a private file on that node and handed to Kiro only as `KIRO_API_KEY` in the process environment.

Sessions created directly in the native Kiro CLI are not automatically imported yet. Joint Bob displays its own Kiro alias transcripts and keeps the corresponding native ACP state alongside them for resume. A Kiro fork copies completed context into a new independent native session; it does not reuse or share the source native session ID. The model catalogue is queried from `kiro-cli chat --list-models --format json` whenever Joint Bob requests available models, without starting a conversation. If the CLI is unavailable, the UI retains the `Kiro default` option. Authenticated resume, cancellation, and cross-node smoke checks on two real machines remain required before Kiro should be called production-ready.

### Linux startup before login

The installer warns if user lingering is disabled. Enable it if Joint Bob must start before you log in:

```bash
sudo loginctl enable-linger "$USER"
```

This is the only installation step that may need `sudo`.

## Install on Windows

Joint Bob is not a native Windows program. On Windows it runs inside a WSL 2 Linux distribution, as the Linux user of that distribution, and you open it from any Windows browser. Git Bash, MSYS, Cygwin, and WSL 1 are not supported; the installer stops there and points here.

1. Open a normal PowerShell window, not an administrator one, and run:

   ```powershell
   irm https://raw.githubusercontent.com/germanilia/joint-bob/main/scripts/install-windows.ps1 | iex
   ```

If WSL is not installed, the script installs WSL and Ubuntu itself, after asking you. Windows then asks for administrator approval (UAC). If Windows needs a restart to finish, it stops and says so: restart Windows and run the same command again. Ubuntu is the default distribution and the one Joint Bob is tested on.

The Linux user is created automatically, named after your Windows user in lowercase, with no password. Run `passwd` inside the distribution if you want `sudo`. Use `-SkipWslInstall` to stop instead of installing WSL.

The script uses your default WSL distribution and:

- refuses WSL 1, a root default user, and Docker Desktop's internal distribution;
- turns on systemd in `/etc/wsl.conf` when it is off, after asking, and restarts the distribution (a copy of the old file is kept as `/etc/wsl.conf.joint-bob-backup`);
- enables lingering for your Linux user, so the services start with the distribution;
- runs the normal Linux installer inside the distribution;
- registers a Windows logon task, `Joint Bob WSL (<distribution>)`, that keeps the distribution running. Without it WSL stops the distribution, and Joint Bob with it, shortly after its last terminal closes.

To choose the distribution or the port of a new installation, or to answer the prompts yourself:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/germanilia/joint-bob/main/scripts/install-windows.ps1))) -Distro Ubuntu -Port 9000 -Force
```

`-Force` answers yes to the prompts for installing WSL and turning on systemd. `-KeepAliveOnly` registers the logon task without installing, and `-NoKeepAlive` installs without it. Run the same command again to upgrade or repair; **Settings > Updates** works as on Linux.

When it finishes, open `http://127.0.0.1:8787/` in a Windows browser and create the administrator. Everything else in this document applies inside the distribution, exactly as on Linux: open it with `wsl -d Ubuntu`, sign in to Pi and Claude there, and use the Linux commands under **Service management**.

To install by hand, enable systemd, restart WSL, then use the Linux installer:

```bash
printf '[boot]\nsystemd=true\n' | sudo tee -a /etc/wsl.conf   # inside the distribution; then run 'wsl --shutdown' in PowerShell and reopen it
curl -fsSL https://raw.githubusercontent.com/germanilia/joint-bob/main/scripts/install.sh | bash
sudo loginctl enable-linger "$USER"
```

Then register the logon task from PowerShell with the `-KeepAliveOnly` form of the command above.

What differs from a Linux machine:

- **Startup.** Joint Bob starts when you sign in to Windows, not at boot: WSL runs only inside a signed-in Windows session. `wsl --shutdown` stops it; signing in again, or `Start-ScheduledTask -TaskName "Joint Bob WSL (Ubuntu)"`, starts it. Remove the task with `Unregister-ScheduledTask -TaskName "Joint Bob WSL (Ubuntu)"`.
- **Files.** Keep the Joint Bob home folder and every project in the Linux filesystem, for example `/home/<user>/joint-bob`. Folders under `/mnt/c` are slow, do not report file changes, and do not keep Unix permissions. Explorer and Windows editors reach the Linux files at `\\wsl$\<distribution>\home\<user>`.
- **Local access.** WSL forwards `127.0.0.1` from Windows to the distribution. If the Windows browser cannot open the local URL while `curl -fsS http://127.0.0.1:8787/api/health` works inside the distribution, `localhostForwarding` was turned off in `%UserProfile%\.wslconfig`.
- **Tailscale.** Install the Linux Tailscale inside the distribution and run `serve-https.sh` there. The distribution joins your tailnet as its own machine. The Tailscale app for Windows is a separate machine and does not serve Joint Bob.
- **Other machines.** By default WSL sits behind the Windows host's address, so machines on your network cannot reach the distribution's ports. Tailscale inside the distribution and a Joint Bob relay both work unchanged. For a cluster behind your own reverse proxy, run the proxy on Windows and point it at `http://127.0.0.1:8787`, or set `networkingMode=mirrored` under `[wsl2]` in `%UserProfile%\.wslconfig` on Windows 11 22H2 or later.
- **Browsers.** Conversation browsers run Chromium inside the distribution and need the Ubuntu system libraries described under **Conversation browsers**.

## Upgrade or repair an installation

Run the same installation command again:

```bash
curl -fsSL https://raw.githubusercontent.com/germanilia/joint-bob/main/scripts/install.sh | bash
```

The installer preserves projects, credentials, settings, tasks, cluster identity, and other state. It builds the replacement in a staging directory before swapping files. Manual installs, push deployments, and self-updates share an OS lock; a competing install fails rather than modifying the same files. A failed activation restores and restarts the previous installed copy without reinstalling its dependencies. Existing `~/.pi-mobile-web` state migrates automatically.

A node can also update itself. Open **Settings > Updates** to check the newest GitHub release, install it on this node, or enable automatic updates for this node. On a cluster, **Update all nodes** rolls the same release out one node at a time, this node last, and stops at the first failure. Updates download the checksum-verified release archive, swap the installation with rollback, restart the node's service, and resume interrupted work automatically. The first release that includes this system must still be installed manually on every node.

## Update from the app

**Settings → Updates** shows the version this node runs, the newest published release, and this node's twins.

- **Check for updates** reads the GitHub release feed. Only a published, non-prerelease `v<major>.<minor>.<patch>` release carrying both `joint-bob.tar.gz` and `joint-bob.tar.gz.sha256` counts as installable.
- **Install** downloads that release, verifies its SHA-256 checksum before extracting, confirms the archive's `package.json` version matches the target, and installs it through the packaged CLI. The swap runs in a detached helper so it survives the service restart it causes. A failed swap restores and restarts the previous installation.
- **Update all nodes** rolls the release out one node at a time, twins first and this node last, so the node driving the rollout is the last one to restart. Only twins accept a remote update.
- **Update automatically** installs a newer release on its own. It checks every six hours and waits six hours after a failure before trying again.

Updates are only available on an installed node. A development checkout reports `development checkout`, disables the controls, and answers the update endpoints with `409`.

Progress and failures appear in the same panel; each node also keeps its own update history in `~/.joint-bob/node.db`.

While an update blocks writes, `/api/health` returns HTTP `503` with `status: "updating"`, not `ok`. If saving recovery records fails, preparation releases the write block without stopping agents. Once records are saved, a two-minute watchdog bounds both agent shutdown and waiting for the installer to restart the service. If that deadline expires, the server exits; systemd or launchd restarts it and the normal recovery path resumes interrupted work. A development server without a service manager must be restarted manually. Further updates are refused until pending recovery finishes, so another attempt cannot overwrite unfinished recovery records. Linux self-updates run in a separate systemd user scope so restarting the node cannot kill its installer.

## Install on EC2 or another remote Linux host

For a persistent remote node, create a supported Linux host, connect over SSH as a non-root user, and run the normal installer there. On Ubuntu, the default `ubuntu` user is suitable.

```bash
ssh <user>@<host>
curl -fsSL https://raw.githubusercontent.com/germanilia/joint-bob/main/scripts/install.sh | bash
sudo loginctl enable-linger "$USER"
```

Choose one access method:

- With Tailscale, install Tailscale on the remote host (see **Install Tailscale** below) and use Tailscale Serve.
- Without Tailscale, use an SSH tunnel for a single node.
- For a cluster without Tailscale, put every node behind a trusted HTTPS reverse proxy on a private network.

Do not expose Joint Bob's plain HTTP port `8787` to the internet. The repository's `deploy/aws-ec2-test` Terraform is an ephemeral smoke-test environment, not a persistent EC2 deployment. See **EC2 smoke test** below.

**Launch an EC2 node from the app.** In the new-conversation dialog, on the "Choose where it runs" step, tick one `aws` secret account (add it in **Settings > Secrets**, or with **New secret account** in the dialog), then open **Launch an EC2 node**, enter a region and instance type, and choose **Launch EC2 node**. Joint Bob runs the AWS CLI with only that account's keys, so the CLI must be installed on the launching node and the account needs `ec2:RunInstances` and `ec2:DescribeInstances`. The instance is Ubuntu 24.04 with an encrypted 24 GB disk and IMDSv2, and it installs Joint Bob on first boot as the `ubuntu` user. Joint Bob opens no inbound port itself, so enter the name of an existing key pair and the ID of a security group that allows SSH from you; without them the instance has no way in. Then reach it as described above, create its administrator and pair it. `GET /api/ec2-nodes/<instance-id>?accountId=...&region=...` reports its state and public address. AgentCore is not supported yet.

## Install Tailscale

Joint Bob does not install Tailscale. Install and sign in to it yourself on every node that will use tailnet HTTPS. On Windows, follow the Linux steps inside the WSL distribution. macOS: install the Tailscale app from https://tailscale.com/download (or `brew install --cask tailscale`) and sign in from the menu-bar app. Linux: `curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up` and complete the printed sign-in URL. Verify with `tailscale status` — it must list this machine before `serve-https.sh` or `bootstrap.sh` can configure Serve. Tailscale has its own account; sign-in is a human step.

## Private access with Tailscale

Install Tailscale, sign the machine into your tailnet, then run:

```bash
~/.local/share/joint-bob/app/scripts/serve-https.sh
```

If Joint Bob uses a custom local port or Tailscale should use another supported HTTPS port, pass both values:

```bash
PORT='<joint-bob-port>' HTTPS_PORT='<443|8443|10000>' ~/.local/share/joint-bob/app/scripts/serve-https.sh
```

Open the HTTPS URL shown by `tailscale serve status`. The default HTTPS port is `8443`. Tailscale Serve keeps Joint Bob inside your tailnet. The script does not enable Tailscale Funnel.

Before using this URL for a cluster, verify both sides of the proxy on this node:

```bash
tailscale serve status
curl -fsS http://127.0.0.1:8787/api/health
```

Serve status must show HTTPS `:8443` forwarding to this node's local Joint Bob port (normally `8787`). Then, from another node on the same tailnet, run `curl -fsS https://<node>.<tailnet>.ts.net:8443/api/health`. A Tailscale machine showing as online does not mean Joint Bob is reachable; the peer check must return health JSON before you pair nodes. Use the actual URL and port shown by Serve status.

Useful commands:

```bash
tailscale serve status
tailscale serve --https=8443 off
tailscale serve reset
```

Use the private HTTPS URL for phone access and cluster pairing. Do not pair nodes over public HTTP.

## Private access without Tailscale

A single remote node can stay bound to its local service port and be reached through SSH:

```bash
ssh -L 8787:127.0.0.1:8787 <ssh-host>
```

For multiple nodes without Tailscale, provide each node with a stable HTTPS origin such as `https://bob-node-1.internal.example`. Every node must be able to reach every other node at its configured origin. Certificates must be trusted by the browsers and Node.js runtimes that connect to them. Each reverse proxy must forward HTTP, WebSocket upgrades, the original `Host`, and HTTPS origin information to `http://127.0.0.1:8787`.

Cluster URLs must be HTTPS origins with no path, query, username, or password. Loopback HTTP is accepted for local use only. Do not use self-signed certificates for a persistent cluster unless every connecting browser and Node.js runtime explicitly trusts your private certificate authority.

## Access through a Joint Bob relay

Any Joint Bob machine with a public HTTPS address can relay for other machines, so they need no Tailscale, open port or public URL of their own. The relay is also a normal working machine. Machines can belong to several relays, for example one per environment. See [RELAY-PLAN.md](RELAY-PLAN.md) for the design.

**Run a relay.** On the machine with the public address, open **Settings > Relay > Serving**, turn serving on, enter its public origin (for example `https://relay.example.com`) and save. Put a TLS reverse proxy such as Caddy in front of Joint Bob for both `relay.example.com` and `*.relay.example.com`; the wildcard certificate needs a DNS-01 challenge. Forward WebSocket upgrades and the original `Host` header. **Check DNS and TLS** confirms that both names reach the relay.

**Add a machine.** Either create a token under **Settings > Relay > Tokens** and send the one-time link to the machine's owner, who pastes it in **Settings > Relay > Joined relays > Add relay**; or enter the relay's address there and choose **Request access**. The machine then shows a six-digit pairing code, and the operator approves the request in **Settings > Relay** only if the codes match. A machine without a direct URL clears its URL in **Settings > Cluster** and is reached through its relays from then on.

**What the relay can see.** Traffic between machines is encrypted end to end with the Noise protocol, bound to each machine's cluster key; the relay only sees which machines talk, when, and how much. Being on the same relay grants nothing: clusters and twins alone decide what is shared and who may sign in, exactly as with direct URLs. Machines that can reach each other directly keep doing so and use the relay only when the direct path fails. Files sync through the relay too.

**Relay choice is automatic.** When several relays can reach a machine, the one that worked last is tried first and the others take over if it is gone. There is nothing to configure per cluster.

**Only your machines.** A relay can be limited to its owner's machines (its twins) with one switch in **Settings > Relay > Serving**.

**Phones.** Every machine on a relay gets a name, and a phone signs in to it at `https://<name>.<relay-domain>` with that machine's own account. **Settings > Relay > Joined relays** lists the phone addresses that work on each relay: this machine, the relay itself, and your other machines there. Each one can be shown as a QR code to scan with the phone's camera. A switch there decides whether other users (accounts whose home is another machine) may sign in to this machine from a phone. Phone sign-in through a relay requires two-factor authentication, is on by default, and can be turned off per relay in **Settings > Relay > Joined relays**. Failed phone sign-ins are throttled on their own and never lock you out of local or Tailscale sign-in. The relay ends TLS for phone traffic, so its operator could read those sessions. Tailscale access keeps working unchanged.

### Accounts and MFA across nodes

Each node starts with one local administrator. **Settings > Users** manages additional people whose accounts live on that machine, not visitors from other nodes. Adding local people requires the optional multi-user setup. You do not need to create another local account to visit a cluster node.

Twins share one administrator. A machine that accepts a twin invitation takes the inviting machine's administrator name and password, once, when the two are paired. Sign in on it with those from then on; sign-ins already open on it stay open. A password changed later on one twin is not copied to the others.

Your home node sends your sign-in record and authenticator key to eligible nodes in clusters you joined. Once synced, sign in there with your home username or email, password, and the **same authenticator**, even when home is offline. Keys travel over the authenticated HTTPS or encrypted relay connection and are encrypted with each receiving node's own storage key. Both nodes must be updated and finish syncing before offline sign-in works. Your unshared projects still need home online because their files and agents stay there. A visitor gains no administrator role on the visited node. Username or email conflicts with another account are rejected, not merged automatically.

TOTP replay protection and attempt limits are per node. The same time-window code can work once on each node; disconnected nodes cannot enforce global one-time use. Recovery codes are **not copied** and require home online, so each remains single-use. Manage MFA at home; changes sync to the other nodes. Older nodes without a synced key still need online home verification. Never fall back to password-only sign-in when MFA is required.

Sharing MFA means trusting the eligible machines with your authenticator key, not just your password verifier. Their OS administrators can access it. A disconnected machine learns about password changes, key changes, disabled accounts, or remote revocations only when it reconnects. Locally blocking a home node takes effect immediately and removes its copied accounts and keys.

When signing into your home node through a phone relay, an account without MFA can enroll it during sign-in. Visitors without MFA must enroll it at home first. **Settings > Relay > Joined relays > Let other users sign in to this machine from a phone** controls visitor phone access only. **Settings > Node > Blocked nodes** blocks another home node in both directions, ending its visitors' sessions and stopping sharing between the pair. Leaving the last shared cluster also removes visitor access. MFA does not override these controls.

## Clusters, sharing, and twins

Install Joint Bob and configure private HTTPS on every machine first. Tailscale Serve is the easiest option, but any mutually reachable trusted HTTPS origin works. On every node, set its name and private HTTPS origin in **Settings > Cluster**, and select a **Joint Bob home folder** in **Settings > Projects**. Before generating or using an invitation, verify each node's `/api/health` URL from every other node; a URL can be syntactically valid and still refuse connections if Joint Bob or its HTTPS proxy is not running.

A node can belong to any number of clusters, and a cluster has no member limit.

### Add a machine with one link

The quickest way to bring in another machine is a link from a machine that is already set up, made under **Settings > Cluster**. The link works once, for 15 minutes.

- **Add a twin** is for another machine of your own. The machine becomes a twin of this machine and of every twin it has, so it gets everything you own. It also joins every cluster this machine is in: a twin receives what you own, while what other people share with you arrives through your clusters, so it needs both to reach the same things.
- **Invite a machine** is for someone else's machine. It joins the clusters you tick and becomes nobody's twin. Nothing is shared until projects are chosen.

On the other machine, open **Settings > Cluster > Use a link**, paste the link and select **Join**. A machine nobody has set up yet takes the same link on its welcome screen, next to the administrator's name and password.

The other machine then joins the relays this machine can be reached on, becomes a twin, and joins the clusters, in that order, and says so when it is done. A step that fails or waits is listed with the reason, and a cluster join left unfinished earlier is replaced; use the link again after fixing it, and the steps already done are skipped. Only the node's administrator can create or use such a link.

The link carries a one-time relay pass when the relay allows it (**Settings > Relay > Serving > Machines on this relay can bring in another machine**, on by default). A relay that runs an older Joint Bob, or has the switch off, gives no pass: the new machine then asks that relay for access and waits for its operator's approval. **Use a link** also accepts a plain cluster invitation, a twin link and a relay token link.

### Set up a cluster step by step

1. On one node, create a cluster in **Settings > Cluster**. That node manages it.
2. Select **Generate one-time link** for the cluster and copy the link. A link works once and expires after 15 minutes.
3. On the joining node, paste the link under **Settings > Cluster > Use a link** and select **Join**. Joining another cluster keeps the node's existing memberships.
4. Choose what to share. Joining shares nothing: in **Selected sharing**, pick the projects or whole workspaces this node shares with the cluster. Every member of the cluster receives them; projects added to a selected workspace later are shared too. Members of your other clusters never see them.

**Twins** are the same user's machines, for example your laptop and your home server. Both sides consent through a twin invitation; afterwards they share everything they own: projects, conversations, tasks, files, transcripts, credentials, routing configurations, push notifications, and update rights. Use twins for your own machines and clusters for machines you share with others.

Inside a cluster, a change travels to two hubs, the lowest and highest numbered other members that answer, which forward it to everyone else. A node that was offline pulls what it missed from the hubs when it returns.

If a machine is gone for good, open **Settings > Cluster** on one of its twins, choose the twin, and select **This machine is lost**. The twin becomes the owner of everything the lost machine owned and removes it from its clusters; when it was a cluster's manager, the most senior remaining member takes over. Install Joint Bob on the replacement and pair it as a twin with the survivor to get everything back. Keep every cluster manager twinned with another machine you own: a lost manager without a twin cannot be replaced.

See [docs/features/clusters.html](docs/features/clusters.html) for the full model, the API, and upgrade notes.

### How synchronization works

Joint Bob moves files between machines itself. File sync is part of the Joint Bob server. There is no separate program to install, no account, and nothing to configure. A project's files are sent only to the nodes allowed to see that project, over the same signed connections as everything else, directly or through a relay.

A project shared with no other machine is not synchronized. When a project is first shared, both machines compare their files before changes flow. Until that finishes the project shows "Checking both machines' files". **Settings > File sync** shows the state of every share, its errors, and the ignore rules.

What travels how:

- Joint Bob's signed HTTPS API exchanges cluster membership, project policy and metadata, conversation transcripts, and other application events.
- Built-in file sync transfers each shared project's files and its worktrees.
- Each node keeps its own `~/.joint-bob/node.db`. Joint Bob never synchronizes the SQLite database as a file.
- Pi, Claude, and Kiro configuration, authentication files, OAuth state, MCP authentication, and daemon control keys remain node-local.
- Twins automatically receive all of the node administrator's owned secret accounts, including project-owned accounts, without a per-account opt-in. Accounts received from another node and other local users' accounts are not forwarded through twins. Project-owned accounts keep their project restriction. The per-account sharing checkbox controls export to cluster members for shared projects the account is attached to. In Settings > Secrets, each owned account can also be shared with selected clusters or individual nodes in them, without enabling attached-project cluster sharing. Sharing a workspace sends its assigned accounts to members along with the workspace's projects. Recipients see read-only copies; edits on the owner update them, and removing the last grant removes the copy when the recipient reconnects. Values already copied cannot be recalled. Credential transfer uses the signed Joint Bob cluster API, not file sync.

Users still install Joint Bob on every node, create a local Joint Bob administrator on every node, configure mutually reachable private HTTPS origins, choose a Joint Bob home folder, and join clusters or pair twins with a one-time link. Pi, Claude, and Kiro authentication is separate and must be completed on every node that will run that engine. Tailscale authentication is required only when Tailscale provides the private network.

## Projects

The **Joint Bob home folder** controls where new projects are stored on each node:

```text
<home>/<workspace>/<project-name>
```

A workspace is a folder directly under the home folder. Joint Bob creates `personal` and `work` workspaces by default. Add more under **Settings > Projects > Workspaces**.

Two more folders under **Settings > Projects** belong to the machine and let you spread its work over more than one disk:

- **Worktrees folder on this machine.** Where the machine keeps worktrees. Empty means `<home>/worktrees`. Existing worktrees are not moved for you: move them to the new folder first, since the change is refused while a project still has worktrees only in the old one.
- **Temporary files folder on this machine.** Where agents and their commands put temporary files. Commands started after the change get it as `TMPDIR`, and every agent is told in its instructions to use it instead of `/tmp`. Empty means the system's temporary folder.

Projects created through the UI are synchronized with the machines they are shared with. To import an existing project, choose its source folder and one of these modes:

- **Move into Joint Bob and leave a symlink** keeps the old path working.
- **Move into Joint Bob** removes the old path.
- **Copy into Joint Bob** leaves the original folder unchanged.

Joint Bob copies or moves the complete local folder, including `.git`, `node_modules`, and hidden files. `.git`, `node_modules`, build output, environment files, credentials, and logs are never synchronized, at any depth. Python environments and installed packages (`.venv`, `venv`, `site-packages`, `dist-packages`, `__pypackages__`), npm/pnpm/Yarn caches, pip/uv caches, NuGet's `.nuget` cache and package archives, and Gradle/Maven caches also stay node-local. Source directories named `packages` or `bin`, package-manager configuration, and lockfiles still sync; each node installs its own dependencies.

Because `.git` stays on each node, a commit pushed from one node would leave the other nodes' git HEAD behind the files they already received. Before every user message and goal turn, Joint Bob checks whether the project is a git repository. If it is, it runs `git fetch` and moves HEAD and the index, never the files, to the upstream commit. It does that only when the files on disk already match that commit, the node has no unpushed commits, and nothing is staged. Commit and push from the same node: an unpushed commit stays on the node that made it.

### Project Git and issues

Joint Bob checks idle project folders for upstream Git changes every five minutes. It fast-forwards the checked-out main branch when Git can update it safely. Staged changes, local commits, and conflicting files stay in place for you to resolve.

The worktree pull-request tool uploads UTF-8 files together in tree requests, using a 4 MiB JSON payload budget rather than one request per file. Larger sets use chained batches and still produce one commit. Binary files and text files too large for a batch use base64 blob uploads. Upload requests are spaced 7.5 seconds apart to reduce GitHub content-rate-limit errors; other activity on the same account can still exhaust its quota. File modes, deletions and the pull request's base are preserved. Binary-heavy pull requests can still take a long time and remain subject to the configured Git PR timeout.

Open a project's row menu and choose **Git repositories**, without opening a conversation. Pick a machine and repository to inspect changes, diffs, history, saved reviews, pull requests, and pipelines. Joint Bob discovers repositories at the project root and in nested folders, including Git files used by submodules. Dependency and build folders are skipped, symlink directories are not scanned, and incomplete scans show a warning. Git data stays on the selected machine.

Choose **GitHub issues** in the project menu for that project's repositories. The issues button beside project search opens a combined view. Select one or more projects and **Apply selection**, then filter by repository, open/closed state, or search the loaded results. Each issue shows its project and repository; duplicate issues from the same GitHub repository appear once. **Load more** fetches older issues. Unavailable repositories show errors without hiding the others. **Refresh** retries them.

Issues use each local repository's GitHub `origin` and the project's existing GitHub credentials. Public repositories can be read without a token; private repositories need an attached account with Issues read permission. Issue browsing is read-only, and issue titles link to GitHub. Combined issue discovery uses the project folders on the node serving the request.

### Costs and security of the accounts

Open **Control panel** in the left bar and choose a project there to follow what it costs in AWS and at OpenAI, in one account or in several: what runs, what it costs right now, the forecast for the month, a breakdown by service, region, account or tag, jumps and unusual spending, and who changed what. The costs are calculated from what runs and what is used, every minute or as often as you choose for each account; AWS's own bill, which is hours behind, can be read as well.

It also tells you what looks suspicious, within seconds if you want: a new user, role, access key or Bedrock API key, the first GPU machine, a service nobody used before, an unknown IP address, secrets or databases used in an unusual way, and protection switched off. You can choose any other event to be told of, and have resources such as EKS clusters, queues and databases watched for problems. What scales by itself within its limits raises no alert. An AI explains the numbers and answers questions about them.

It works with AWS access keys from Secrets, AWS CLI profiles, the IAM role of the EC2 instance the machine runs on, and IAM roles that one of these takes. An organization of OpenAI is read with an admin key: its bill, what its models cost right now, new keys and its audit log. You choose which of the machines that share the project hosts the costs, such as a server that is always on; all of them show the costs and can change what is followed. Alerts go to Joint Bob, push notifications, ntfy or Telegram, and reports are made on request or by a schedule. AWS charges about $5 a month for each account at the default pace, and OpenAI nothing.

For an emergency each account can have a kill switch, which you set up in its settings: for AWS it deletes all IAM users, and for OpenAI it revokes all API keys. It first shows who would go and who stays, and does nothing before you type the account's name. See [docs/aws-costs.md](docs/aws-costs.md).

## Conversation settings

Use a conversation's row menu to change its **Classification**, including after it starts. Choose a configured label, **Other** for custom text, or **Unclassified** to clear it. Labels sync between paired nodes. Configure the available labels in **Settings > Labels**.

New conversations use the model and thinking defaults in **Settings > Harnesses**, not the last conversation's choices. Pi defaults to `openai-codex/gpt-6.2-sol` with medium thinking; Claude defaults to `opus` with medium effort; Kiro starts with the `default` model sentinel and medium effort; available models come from its native CLI catalogue. Each harness declares these defaults beside its adapter in `src/harnesses/`. Settings overrides are node-local and apply to new conversations without a restart. Existing conversations and forks retain their saved choices.

**Retired models are replaced.** When a release retires a model, no picker offers it, and every saved choice of it moves to its replacement when Joint Bob starts: defaults, pools, automations, routing and existing conversations. For example, `gpt-6-astra` becomes `gpt-6.3-astra`, `gpt-6.1-sol` becomes `gpt-6.2-sol`, and a retired Claude release becomes its family (`opus`, `sonnet`, `haiku` or `fable`). A choice moves only when this machine's model list has the replacement, so until then the old model keeps running. Records of past runs keep the model that ran. Pi can still use other providers' models.

**A new conversation never opens on a model the machine cannot run.** When Pi's default cannot run on a machine, new Pi conversations there use a model that can, and **Settings → Harnesses** shows that model and names the saved one. Nothing is rewritten until you save those settings.

**Full Auto is the default.** New conversations, new automations and conversations Bob starts use Bob Auto across every agent. Joint Bob's own work set to **Automatic** uses the model Full Auto picks for routine work.

**Fork conversation** works while the original is running. The fork gets an independent copy of completed history, excluding an unfinished tool exchange and queued work. The original keeps running; later output does not appear in the fork. A request from another node snapshots history on the original's owner.

## Learning

Open **Settings > Learning** on any node. Choose a cluster to see its shared projects and general lessons, including which node contributed each lesson. Project lessons stay in that project's `.agents/knowledge/`; learned general lessons live in Joint Bob's node database. Lessons shipped with the release are shown separately.

**Contribute to learning** is off by default on each node. Turning it on lets Bob review eligible conversations and save lessons without a source checkout. Turning it off stops this node from learning from conversations; it still applies shared lessons. Node administrators can add, edit and remove general lessons, and project members can edit their project's lessons where the project permits edits. Private conversations don't contribute.

Use **Ask an agent** to explain lessons or suggest changes. Pick the harness for that request, then review and apply the proposed change in the same screen. The Routing tab shows the active configuration and recent recorded routing decisions. Nodes keep their own routing configuration selection, and conversation reviews do not rewrite routing policies.

On the installed node, `joint-bob learning status`, `joint-bob learning enable`, `joint-bob learning disable`, `joint-bob learning list`, and `joint-bob learning routing` manage or inspect learning without a checkout. `joint-bob learning add [cluster-id]` reads `{"subject":"verification","text":"Check the result.","evidence":"A failed check was missed."}` on stdin. `edit` reads `id`, `updatedAt` and `text`; `remove` reads `id` and `updatedAt`. The CLI runs as the OS account that administers the node. The authenticated `/api/learning` endpoints power the screen.

## Notes and automatic backlog

Notes are paused conversation drafts. Save a title and prompt, choose the agent, model, thinking level, execution node and secret accounts, and attach up to four images. Without a schedule or automatic processing, saving does not start a conversation. **Start conversation** sends the saved draft through the normal conversation queue on the selected node, without falling back to another node.

Set a one-time **Start after** date to make a note eligible at that time. Scheduled notes wait for capacity even when automatic backlog processing is off. For recurring prompts, use Scheduled tasks instead.

In Notes, enable automatic processing and choose the parallel limit. A limit of 1 runs notes one by one; 2 fills up to two running conversations. The limit includes existing conversations, not just notes. The oldest eligible drafts across every project on this node start as slots open. The queue runs on the server, even with the browser closed. Failed or interrupted launches stay available for review and are not automatically retried.

Notes follow the same project-sharing permissions as conversations, including twins and selected cluster projects. Shared notes can be read, edited, deleted, or started from another authorized node; images and launch settings travel with them. Cached notes remain readable when their home node is offline, but changes and starts require that node. Queue settings and automatic dispatch remain on each note's home node, so shared copies never launch twice.

## Automations

An **automation** is instructions for an agent plus what starts it: the clock (a **schedule** trigger) or a call to a secret address (a **webhook** trigger). Each automation has exactly one trigger, and you can switch it later. Automations are made and edited only in the control center's **Automations** tab, in one editor for both triggers. **Scheduled tasks** and **Webhooks** in a project menu, a conversation menu or the chat toolbar open that tab for the project; there is no separate scheduled-tasks dialog and no Webhooks tab in Settings.

The editor has five tabs. **Setup** holds what starts it, the name, the project, the instructions and tags. **Trigger** holds the schedule or the webhook's address, attachments and allowed senders. **Run** holds where and with what it runs: a new conversation each time or one conversation, the machine, agent, model and reasoning, a fresh worktree, review and Guardian settings, turning it off after a failed run, and auto reply. **Context** holds the secret accounts, files and tools, skills and memory that every run gets, whatever started it. **History** lists its runs and calls. A scheduled automation can have files, skills, memory and secret accounts; a webhook can pick its machine, model, worktree and auto reply.

**Schedule trigger.** A schedule works like a meeting in a calendar: **Once** on a date and time, or repeating every few minutes, hourly, daily, weekly or monthly (on the first day's date), from an optional first day **Until** an optional last day, with chosen days of the week and quiet hours. A one-time automation, or one past its last day, shows that it has no run left. A project automation chooses Pi, Claude, or Kiro and creates a fresh conversation each run with that agent's normal project settings and inherited workspace/project credentials. A conversation automation queues the prompt in the existing conversation, retaining its settings and credentials. `[date]` in a project schedule's name is filled automatically as `YYYY-MM-DD` from the run's scheduled time in its timezone, before the agent starts; other bracketed placeholders still use agent completion. Missed offline runs are skipped without replay, runs of one automation never overlap, and daily and weekly schedules skip nonexistent DST times and run once at repeated ones. Edits and pauses never alter an already claimed run; saved settings apply on its next execution. Failed runs retry at the next scheduled time unless **Turn the automation off after a failed run** is chosen. Interrupted dispatches still pause to prevent an uncertain run from overlapping a later one. The **Cron** conversation filter uses persisted provenance, not editable labels.

**Webhook trigger.** The address is a secret, shown once when the automation is saved or when you make a new address; the old one stops working at once. A call starts a new conversation in the project or adds a message to one conversation. Switching a webhook to a schedule makes its address stop working; switching a schedule to a webhook makes a new address, shown once.

**Where they live.** Each automation stays on one machine, its owner: the secret, settings, run history and call history are not cloned to twins, and runs happen only there. The owner is this machine or an active twin, not an ordinary cluster member; choose it before creating, and the project and conversation choices come from it. Management requests route to the owner, so you can list, edit or delete a twin's automations from your laptop. If the owner is unavailable the request fails without creating or running anything locally; after an uncertain response, check the owner's list before trying again. **Transfer to another machine** moves an automation, its settings, files, skills, memory and settled run history, to another machine that shares its project, after active runs finish. The source is turned off first and the move never retries blindly. A webhook gets a new address on the new machine. Conversation ownership transfers through the normal ownership protocol; ticket conversations must use the ticket ownership workflow instead. Every machine of a cluster must run the same version for these commands to work between them.

Automations and their run history stay in the owner's SQLite database. They are not synchronized as files. Deleting an automation leaves its conversations intact. Scheduled tasks and webhooks of earlier versions became automations when the node first started: their ids, schedules, next runs, histories and webhook addresses are unchanged.

## AI-DLC

AI-DLC runs a project's feature work as a planned process built on [awslabs/aidlc-workflows](https://github.com/awslabs/aidlc-workflows): you plan in a conversation, then either build it there or hand it to automations.

**Set up a project.** Tick **Set up AI-DLC workflow** when creating a project, or open the project's **⋮** menu and choose **AI-DLC**. The wizard asks which tools and accounts the project uses, then for roles, work types, delivery modules, merge rules and notifications, and ends with a plan you approve. It writes `.aidlc/config.json`, `.aidlc/workflows/` and, with core delivery on and both code and pipelines on GitHub, two files in `.github/workflows/`, then commits only those. Push the commit. Secret accounts stay in Joint Bob and never enter the repository.

**Settings → AI-DLC.** One place for what every new setup on your machines starts from: the model that reads what you write (Full Auto unless you pick one), the roles, types of work and depth, whether a conversation may skip AI-DLC, whether new AWS releases install by themselves, and what may merge without your signoff. A project already set up keeps its own settings. Automations AI-DLC creates run on Full Auto unless you pick an agent in the wizard.

**Start from your own words (optional).** A new setup opens on **About you**. Write about the product and its state, how you see the process, your roles in the company, and anything else, for example what to look at in the automations you already have. The model shown under **Model that reads it** reads the text together with those automations and fills in the next steps instead of the recommended answers. **Automatic** is the choice from **Settings → System AI**; you can pick another model for this reading, and the assessment's **About the company** step has the same picker. When the automatic model is not available on the machine, the step says so and selects one that is. It lists every answer it changed and what each of your automations does. You can change any of them, and nothing is saved before you approve the plan. Your text is not saved or committed. Skip the step to start from the recommended answers.

**Local only.** To try AI-DLC on your own machine before automating anything, tick **Local only: no automations for now** at the top of the wizard. Saving writes and commits `.aidlc/config.json` and `.aidlc/workflows/`. It creates, changes and removes no automations, webhooks or CI workflows, so ones you already have keep running, and conversations offer no hand-off. Untick it later and approve the plan to add automation.

**Every source in its own tool.** The **Tools & accounts** step has one card for each thing the automations work with, and each card has its own tool, place, account and rules:

| Source | Tools |
| --- | --- |
| Code | GitHub, GitLab, Other |
| Tasks | GitHub Issues, GitLab Issues, Jira, Trello, Linear, Other |
| CI pipelines | the same place as the code, GitHub Actions, GitLab CI/CD, Jenkins, Other |
| Errors from your app | Sentry, Datadog, Grafana, AWS CloudWatch, Other, or whatever calls the address |
| Deployments | GitHub Actions, GitLab CI/CD, Jenkins, Other, or whatever calls the address |

They can be in different places: code on your own GitLab, tasks in Jira, errors in Sentry. A project whose remote is at GitLab starts with GitLab for code and tasks. When you change the code host, tasks that were there move along; tasks in another tool stay. In the code's own tool, a card uses the code's repository and account until you give it its own. A Custom secret account holds the variables of tools without an account type of their own; the card names them. Joint Bob creates webhooks in GitHub and GitLab; for the other tools it gives you the address and says where to add it. Update every machine that shares the project before you save these settings: older versions cannot read them.

**What makes the AI start a task.** In the same step, choose a label, a status (column or list) or an assignee. Creating a task is not enough: the AI works only on tasks that match. **Extra rules** are plain sentences every automation reads first, such as "Use the issue type Story". For **Other** tools, describe there how to reach them. They are saved in the repository, so never put a secret there.

**Your own GitLab.** Choose **GitLab** and put your server's address in the GitLab secret account as `GITLAB_URL` (`https://gitlab.example.com`, or with a path such as `https://example.com/gitlab`). The wizard shows which server each saved account signs in to, and never sends a token to an address read from the repository. **Repository** also takes the project's full address; the plan warns when it is on another server than the account. A certificate from your company's authority works when the machine's operating system trusts it (Node 24.5 or later; restart Joint Bob after adding it). If GitLab refuses a webhook to a private address, an administrator has to allow it under **Admin → Settings → Network → Outbound requests**.

**Accounts and notifications.** Under each account the card says what the automations do with it and which rights it needs. For messages, the **Notifications** step offers an ntfy topic, a Telegram chat, a Slack channel, another way you describe, or none. Both stay on the machine and never enter the repository.

**AWS's versions.** AI-DLC is one of the machine's agent tools. Joint Bob installs it, updates it daily along with Pi, Codex, Claude and Kiro (**Settings → Updates**), and checks again when a new AI-DLC conversation starts. A new conversation brings the AI-DLC files in its folder to the newest version. When you continue an older conversation, the folder stays on its version and the conversation asks you to **Upgrade** or **Keep**. The version belongs to the folder: conversations in one folder share it, and a worktree keeps its own. To hold a folder, Joint Bob writes AWS's `.aidlc-version` pin and tells Git to ignore it. AWS ships files for Claude, Codex and Kiro; Pi and Antigravity follow the stages without them. The **AWS updates** step shows the versions, and **Keep the project on it** holds the project on one version for everyone. Commit that `.aidlc-version`; Joint Bob never moves such a project.

**Start work.** In a configured project, New Conversation offers **Manage this conversation with AI-DLC**. Describe the work and it is classified with the decision model from **Settings → System AI** (by keywords when there is none); you can change the type. Tick who is taking part so each person is only asked about their own area. The interview starts by itself. Joint Bob puts AWS's files for the conversation's agent into the folder; commit them with the project.

**Watch the progress.** An AI-DLC conversation has a bar above the messages: the track and its depth, the stage it is on or waiting for you on, and how many stages are done. Open it for the track's description, who is taking part, every stage by phase with its status, and the changes so far. It updates while you watch. The agent reports each stage and track change, and what AWS's engine writes in the folder is read too, so a stage nobody reported stays as it was. The stages and tracks are AWS's own, from its [Stage-by-Scope Matrix](https://github.com/awslabs/aidlc-workflows/blob/main/docs/guide/05-scopes-and-depth.md#stage-by-scope-matrix), and the agent is told to run exactly the stages the matrix marks for the track. Hotfix uses AWS's `express` track.

**Choose your own stages.** When you start a conversation, **Stages** under the type of work shows the matrix's ticks, and you can change them. While the work runs, open the progress bar and press **Change stages**; saving sends the agent a message saying what to add and leave out. Setup stages always run, and a stage that has started or finished stays. Changing the type of work brings back that track's stages. The history of stages is kept on the machine that ran them.

**Assessment instead of building.** A project that has no AI-DLC setup yet can be set up as an **Assessment**: open **AI-DLC** and choose **Assessment**. It is for working with a company's people on how they work, and it builds nothing. You can start by describing the company, then edit the people taking part (the ready-made ones are only a starting list), their flows, and the language of the documents. Each new conversation asks who is in the room and which flows to cover. It asks one question at a time, follows up at most twice on a point, sorts flows into connected and stand-alone, and asks where data lives, who may see and approve what, and where people communicate. It writes a plan with milestones, flows, requests and session notes under `assessment/`. These record what named people say and reach every machine the project is shared with. In a Git folder you choose whether they are committed; nothing is pushed.

**Listening to the room (optional).** In an assessment conversation, **Listen to the room** turns speech into text at each pause and offers questions worth asking. **Stop and send** saves the transcript in the project and hands it to the conversation. Tell everyone before you record. It needs speech-to-text (**Settings → Voice**) and the System AI model; separating voices afterwards needs an ElevenLabs key attached to the project.

**Designer and PoC.** **Designer** is one of the roles: asked about what using the product should feel like, the main screens and flow, and the look. **PoC** is one of the types of work: a demo that lets a customer get a feeling for the application. Choosing it ticks Product / PM, Designer and Tech Lead. The conversation settles the demo with them and waits for approval before building. The demo is never merged into a delivery branch or handed to automations, and the customer sees it only after a person has checked it. A project saved before PoC existed has to tick **PoC** on the scopes step and save again. Machines on a release older than this one cannot read a setup that lists PoC or Designer, so update them first.

**Every conversation knows the setup.** Once the wizard has saved it, each conversation in the project is told where the settings are, including ones started without the AI-DLC tick. To get AWS's `/aidlc` command in such a conversation, begin a message with `/aidlc`, and Joint Bob adds the files first. In a Git project, a new worktree gets the saved setup even before you push it. Until the plan is approved, nothing is saved and conversations know nothing about it.

**Automations.** The Automations step shows how work moves from plan to merge, then each job as *When → who does it → Then*. Reopen **AI-DLC** to change it. Agent and model choices made in the Automations screen are kept.

**Automations you already have.** The **Your automations** step reads the project's automations from every machine. The decision model from **Settings → System AI** reads what each one is told to do and matches it to a job; without one, only names are compared and the step says so. Clear matches are imported for you, the rest you decide. An imported automation does its job in the process, so AI-DLC creates none for it; several can share a job. For jobs none of yours does, let AI-DLC create them or leave them off. Importing changes nothing in an automation: AI-DLC never edits, pauses or deletes one it did not create. When your own automation reviews changes, the merge-gate files are not added.

**What starts an automation.** Each job starts at once through a webhook, or on a schedule that looks for work. You can switch both ways; its built-in instructions follow. A webhook gets a new address when you switch back to it, or when it has to listen in another tool or repository.

**Plan and approve.** Saving starts with **Review plan…**, which opens the last step and changes nothing. It lists each automation as created, changed (and what changes), deleted or left alone, each webhook with the repository, events and account, and each file. Only **Approve and apply** carries it out.

**Webhook rights are checked first.** For every webhook in the plan, Joint Bob reads the repository with the chosen account and says when the account cannot create it, and why. It only reads. A fine-grained GitHub token does not show whether it may write webhooks, so such a webhook is marked **Create, unchecked**. **Create the webhook for me** refuses up front too, and leaves the webhook address as it was.

**Webhooks.** Joint Bob can create them in GitHub (an admin of the repository, with a classic `repo` token or a fine-grained one with **Webhooks: write**) and GitLab (Maintainer role, `api` scope) when the machine has a public address or a relay. For a GitLab of your own, the machine's private address also counts. Otherwise the wizard shows the address once, says where to add it and why it could not. Joint Bob removes only webhooks it created. The wizard is for the machine that owns the project, signed in at home.

**Automations screen.** Filter by **Project**, **AI-DLC** or **General**. General automations belong to no single project.

**Auto-merge** works only with the code on GitHub and the pipelines in GitHub Actions; elsewhere you merge every approved change yourself. It happens only when a pull request has the `aidlc-auto-merge` label, an approval of its latest commit from a second GitHub account with access, a passing targeted-test run for that commit, no protected paths and a size within your limits. A change under `.aidlc/` or `.github/` always waits for a person. Turn on **Allow auto-merge** and branch protection in the repository.

**Across a workspace.** To build features that touch several projects, open AI-DLC from the workspace's header in the project list (the sliders icon) and tick the projects. Joint Bob creates an orchestrator project in the workspace: its own Git repository holds the shared settings, specs and conversations, and no delivery automation runs for it. A new conversation in a ticked project then covers them all: each gets a worktree of its own, so every change is committed to the repository it was made in, with `merge --project` or `pr --project`. **Only this project, as usual** in the dialog keeps the old behaviour. At hand off, the conversation creates a parent task in the orchestrator's tracker and one task per changed project in that project's tracker, where its automations pick it up. A conversation across projects runs on the machine that has all of them, and a failure in one repository does not undo another. Update every machine that shares the workspace first.

## Bob Master on Mac

On the Mac running Joint Bob, update to the latest release and choose **Settings → Bob Master → Open Bob Master**. The release includes the companion for Apple Silicon and Intel Macs running macOS 13 or later. First open places Bob Master in `~/Applications`. After an update, Joint Bob replaces a running copy by itself once you have not used it for two minutes. A call or a request is never cut off, and the panel shows only if it was open. **Open Bob Master** replaces it at once and confirms the version in Settings and the Bob menu. Use the Bob menu or press **Control–Option–B** to open the panel. Type **Open Spotify**, **Open Bob**, or **Show my running tasks**. You can also say the full name of an allowed installed app, such as **Microsoft Excel**, or name a settings section, such as **Take me to voice settings**.

Server-only updates reuse the signed Mac app. The Bob menu shows the connected Joint Bob version. When native code changes, macOS can request permissions again for an ad hoc signature. For a stable identity across native builds, use a trusted code-signing identity in the Mac login Keychain. Put its 40-character certificate fingerprint in `~/Applications/.joint-bob-master-signing-identity`, or set `JOINT_BOB_MASTER_SIGN_IDENTITY` in the node process. Only the fingerprint belongs in the file. The private key stays in Keychain. Changing identities can require approval again. If the chosen identity is unavailable, the installer preserves the previous app.

Bob checks running apps before launching anything. It brings the matching app forward and preserves the current window. For a website, Bob can reuse a running Safari web app or a matching tab in Safari, Chrome, Edge or Brave. In Chrome, Edge, Brave and Safari, Bob opens the page in the tab in front when that tab already shows the same site, shows no page yet, or is the tab Bob opened its last page in, so one request after another stays in one tab. A page of yours on another site is left alone: Bob opens a tab of its own and uses that one from then on. This needs Accessibility access only. Bob looks at the tab in front and at no other, so after you move to another tab it opens a new one. A tab Bob opened anew is known by the site it shows for ten minutes. A tab whose address the browser does not give is left alone, and a browser too busy to answer is not waited for: the page opens in a new tab. Safari’s window does not name the page it shows, so Bob reads the address from the page itself. Checking the addresses of the other tabs needs macOS **Automation** access. A request never raises that prompt. With the browsers open, choose **Bob → Permissions → Let Bob switch to open tabs** once. Until then, Bob opens the page in a new tab unless the tab in front is one it can use. Addresses are compared on the Mac. Naming a browser limits the check to that browser. A plain site request can reuse an open page on the same site. A specific link, search or page read requires a matching address. If several tabs match, select the right one and choose **Resume**, or choose **Open new tab**. Firefox supports checking the current page only when Accessibility exposes its address.

Press **Control–Option–R** or choose **Bob → Record for review** for a longer request. Wait for **Recording**, speak with as many pauses as you need, then press **Control–Option–R** again. Correct the transcript if needed and press **Return** to run it. Silence never submits a review recording.

Press **Control–Option–B** to start a command that runs automatically after a pause. Press it again to finish sooner. Bob waits longer after unfinished phrases such as “I want you to”. Use the pencil to type instead, **Control–Option–M** to mute, or **Control–Option–Escape** to stop recording and cancel pending actions. Say **Open YouTube in Safari** to bring Safari forward, or **Open YouTube** to use your default browser. These commands and explicit web addresses like **Visit example.com in Safari** run without a model. macOS prompts for microphone access. On macOS 26 or newer with the selected language installed, on-device mode uses Apple’s SpeechAnalyzer. Other configurations use the system recognizer, which also requires Speech Recognition access. When Bob Master opens without Accessibility or microphone access, its panel lists what is missing beside the buttons that grant it. **Bob → Permissions** shows that list at any time.

**Listening through OpenAI.** In **Settings → Bob Master → Voice**, choose **OpenAI live voice model** and one of your saved OpenAI secrets. Bob then sends the microphone to OpenAI's GPT-Live model while it listens and gets each word back as you say it, about a quarter of a second after you finish a request. Your voice leaves the Mac for as long as the line is open. OpenAI bills the open line by the minute, so the line rests after 15 seconds without words and opens again when you speak. It takes a second or so to open, and Bob keeps the sound of that time. Nothing the model says is played. If the line cannot open or drops, Bob listens on this Mac for the rest of the call and says so in **Inbox → Master Bob**. Unusual names can still be misheard by either recognizer.

If dictation times out before the final words arrive, review the text before sending. **Bob → Permissions** shows the current grants and opens the Accessibility pane even when access is already allowed. The panel shows **Live** after the first microphone samples arrive. If the microphone stops delivering samples, Bob retries once. Check **System Settings → Sound → Input** if it reports a silent or disconnected microphone. Speech recognition can also finalize a transcript at the end of an utterance.

Choose **Conversation** on the panel or say **Start conversation mode**. The **Live** microphone stays on while Bob responds and works. Start another request or say **Stop** to interrupt pending steps. Say **Hang up**, press **Control–Option–Escape**, or close with **×** to end the conversation. Mute pauses listening until you unmute. Closing or interrupting cannot undo an action already sent to another app. Drag the top handle to move the panel. Bob answers in writing: the panel shows what it heard and its replies. Nothing is read aloud for now, so Bob never hears itself, and **Read replies aloud** in Settings is switched off.

While a conversation is open, Bob reads your words with its built-in rules as you speak. A request ends when the recognizer closes its last phrase and no words follow. The loudness of the microphone decides nothing, so a quiet voice or a pause in the middle of a sentence does not cut a request short. Words that end as if more follows, such as **and** or **the messages from**, wait a few seconds for the rest. A complete command that is safe to repeat, such as opening an app, starts when its phrase closes. If the sentence goes on, the whole sentence runs. Answer a question from Bob with a spoken **yes** or **no**. Other words said while a task waits for you become a new request and replace it. A bare **okay**, **thank you** or **um** asks for nothing, so Bob ignores it.

**Talk on while Bob works.** Bob takes no further action while you speak, until it is clear what your words are for:

- A quick command is carried out beside the work, which goes on. While Bob writes a long text you can say **Open Chess**, **Put Safari on the right half**, **Close Notes** or **Turn it down**.
- Words that belong to the request are added to it. Bob goes back to the same app with your earlier request and the new words together, and is told what it already did there, so **Write an email to Dana** followed by **it should say that the build passed** ends in one draft.
- Another request that takes longer goes first. The work before it goes on afterwards when you still want it. Words that add on with **and**, **then** or **also** run when that work is done.
- A remark, such as **that looks nice**, changes nothing. **No**, **wait** or **stop** ends the work.

TypeSafe Jev tells these apart, so choose it as the decision provider. Without it, words said during work inside an app stop it and are added to it, and a complete command such as **Open Notes** replaces it.

**Windows.** Say where a window goes in your own words: **Make the Safari window just the left half of the display**, **Minimize Chess and bring Dictionary up to full size** or **Close Notes and Numbers**. No model is asked. **Close Chess** quits Chess when it has one window and closes the one in front when it has more. When the name you say fits neither the app in front nor its window, Bob leaves the window alone and asks which one you mean.

**Draw on the screen.** Say **Draw a sailing boat on my desktop**, and Bob draws over everything on the screen, one part after the other. Your clicks go through to what lies below. Right after it, **Make the boat bigger** or **Add a sun** changes the drawing. **Erase the sun** takes one part away, and **Erase that** or **Control–Option–Escape** takes away all of it. You can draw while Bob works on something else. **Circle the total on this page** and **Outline the bridge on my wallpaper** are about something you see there. For these, Bob sends one picture of the screen to the model, which needs a realtime planning model and Screen Recording access. With Google AI Studio or OpenAI Realtime under **Planning**, a quick text model on the same key draws. With another connection, your planning model does.

**Dictate.** Say what your words are for, and then the words: **Compose a new email. The subject will be lunch on Friday. The body will say, hi Dana, are we still on for Friday?** Bob opens the email as soon as you have asked for it. It then writes the subject and each further word into the message while you speak, without a model. **Start a new paragraph and say**, **The location will be the harbour**, **Send it to dana at boats dot example** and **Go ahead and say, with love, Robin** work the same way. **Compose a new email to Dana Levi** opens the email and enters the name, and Bob asks you when several people have it. Dictated words also go into the email, event, note or document in front, and into an email on a web page such as Gmail. When you go on without an introduction, Jev tells the next words of your text from words for Bob: **Are you still coming?** is written down, and **Make it shorter** is not. Bob sends the message once you say **Send it**, and asks first.

**Change what Bob wrote.** After **Write a short story about a lighthouse in TextEdit**, go on with **Make it shorter**, **Add a title**, **Put it into Spanish** or **Change twelve to fifteen**. Bob replaces its own text where it stands, in documents, notes, messages and emails, also one you dictated and also some requests later in the same call. What you wrote around it stays. A text of Bob’s that you changed yourself stays as it is, and Bob says so.

**Your calendar.** **Go to the week of the 14th** and **Show me next month** turn Outlook, Apple Calendar or Google Calendar to that part, with the calendar's own commands. After **What do I have on Wednesday?**, **Am I free on Thursday afternoon?** or **What’s my next meeting?**, Bob also reads the day and answers. **Accept the meeting I have on Wednesday** goes to that day before Bob looks for the meeting.

**Ask about the window in front.** **Is this ready to print?**, **What does Dana want?** and **What does this error say?** get an answer from what the window shows, in one to two seconds. With a planning model that sees pictures, this also works in apps that show Bob no text, such as a 3D-print slicer. When the answer is not in the window, Bob looks for it in the app.

**System Settings.** **Turn on dark mode** and **Make the pointer bigger** open the right page and make the change there. Bob asks before the first change of a request, and that question has no **Always allow**. **How much memory does this Mac have?** and **How much free space is left on my disk?** are answered from their pages without a question. Pages that hold passwords, privacy, users or your Apple Account stay yours. So do those that can lock you out of this Mac or let someone else in, such as **Sharing**, **Lock Screen** and **Software Update**. Bob opens such a page and leaves the rest to you. You can add another job in the same breath: **Turn on dark mode and then open my calendar**.

Bob keeps the conversation. A request that failed stays in it with what Bob had done and why it stopped. With Jev as the decision provider, Bob asks Jev whether your next words carry on the request before them. Words that correct it, complete it or answer Bob’s question are then worked on together with that request, in the app or on the page it was about: after **Send an email to Dana**, **you misspelled it, try searching just for Dana** corrects the recipient and is no web search. **Continue** goes on with the last request where it ended, and **Try again** starts it once more. Words that stand alone, such as **Open the browser**, run as a request of their own. The last four requests are kept, on this Mac, until you stop Bob with **Control–Option–Escape** or quit it.

You can change the destination while Bob is working. If Bob has collected links and you say **Use Outlook instead**, Bob keeps the links for that draft. A named app takes precedence over a remembered preference. Bob waits for the new editor and checks the links in the draft. An unrelated request starts fresh.

Try **Open Notes then open YouTube in Safari**. After a successful run, say **Remember that as study time**. Later, say **Study time** to repeat those steps. You can also say **Search YouTube for jazz in Chrome**, **In Safari instead**, or **Run Apple shortcut Focus Time**. Replace Focus Time with a shortcut you have in the Shortcuts app. Try **Search for AI content on YouTube**, then **Search there for robotics**. Say **No, on YouTube** to repeat a Google search on YouTube.

Say **Scroll down**, **Page up twice**, **Go to the bottom of the page** or **More** to move the window in front. **Scroll down a bit** goes a third of a page. **Scroll down slowly so I can read** goes on by itself until you say **stop**, and **faster** or **slower** changes its pace. That works in documents, sheets, lists and web pages, wherever the keyboard is, and while Bob is busy with something else. Name a command from the menus of the app in front the way its menu names it: **New tab**, **Zoom in**, **Reload the page**, **Close this tab**. Bob runs these without a model, in under a second, and a typed command acts on the app you were working in. They need Accessibility access. Bob asks first when the name of the command says it sends, deletes or buys, such as **Empty Trash**, and before every menu command on a Mac whose language is not English. A command that two menus name alike goes to the planning model.

With **Jev** as the decision provider, Bob also carries out the standard Mac actions without waiting for the planning model, usually in about half a second. Say them your own way: **Put this on the left half of the screen**, **Make the window a bit bigger**, **Go full screen**, **Show Chess next to Font Book**, **Turn it down a little**, **Mute**, **Set the volume to 40**, **Open Wi-Fi settings**, **Open my Downloads folder**, **Hide Mail** or **I'm done with Chess, quit it**. Jev decides one step at a time, and Bob starts each step as soon as it is decided. When Jev is not sure, the planning model takes the rest and is told what has already been done, and work inside an app's window still goes through the usual approvals. Jev also says which entry of a list you mean, so **Open the email from Dana** opens it at once when it is in view. A search that names no website, such as **Search for the emails from Dana**, is Jev's to place: it goes to the app in front when Jev reads it as a search inside that app, and to the web otherwise. In a conversation Bob asks Jev at your pause, so a whole request that is safe to repeat starts before the pause is over. Moving, sizing and closing a window need Accessibility access. Quitting asks the app to quit the way its own menu does, so an app with unsaved work still asks you. Bob passes its question on with the answers it offers, also when you close a window, and your next words answer it: **Don’t save it**, **Delete it** or **Cancel**. You can say it at once as well: **Close this window without saving**. An answer counts for the document the app asked about. When the app goes on to the next one, Bob asks you again, unless you said **none of them**. Bob does not lock, sleep, restart or shut down the Mac and does not empty the Trash. Jev receives your words, the names of installed apps your words name, the name of the app in front and the names of the apps that come with macOS. With a page in front in Chrome, Edge, Brave or Safari, Jev also receives the name of that page’s website, such as **shop.example.com**, and says whether your request is for that website: **Search for phone cases** in a shop is then typed into the shop’s own search, and **Search for the weather** still goes to the web. Nothing else of the address is sent, and Joint Bob’s own page is left out.

In a voice conversation, Bob can bring an allowed app or a known site forward as soon as you name it at the start of an instruction. For example, say **In TextEdit, point out the Format menu**. Bob can open TextEdit while you finish speaking. Typing, changing a field and anything that requires approval wait for the full request.

With Jev as the decision provider, Bob checks whether you have gone on to a further instruction each time you say a word such as **and** or **then** or end a sentence, and starts on the instructions before it while you keep speaking. Say **Open Chrome and search YouTube for dogs and put the top ten in Excel**: Chrome opens while you say the search, and the results load while you say the rest. Bob starts this way only what opens or places something: an app, a page, a folder, a page of System Settings, the place or size of a window, the volume, or hiding an app. Anything that asks you first, quits or closes, works inside a window or needs the planning model waits for the whole request, which then skips what is already done. If you change your mind in the middle of the sentence, the whole request decides what happens, and what Bob already opened stays open. When a step comes out worded differently for the part and for the whole request, both run, so a page can open twice. This works in a conversation and for a single spoken request with on-device dictation. **Inbox → Master Bob** shows each part Bob started on and when.

Try **Search YouTube for macOS accessibility and show the titles and view counts**, then **Use the Chrome browser instead**. You can also say **Visit example.org and summarize this page**. With Accessibility access and a planning model, Bob shares a text excerpt from the requested address with that model without asking again. This can include private page content. Choose a local model to keep page text on this Mac. Bob skips form fields and embedded frames. Redirects, sign-in pages or missing Accessibility text can prevent a match. This feature only reads text.

**Working in a web page.** With a planning model and Accessibility access, Bob also works inside a page in Chrome, Edge, Brave or Safari: it reads the page’s links, buttons and fields, presses them and types. Say **Open AliExpress and search for a phone case**, then **Add the first one to my cart**, or, on a travel site, **Search flights from Tel Aviv to Rome on the fifth of May**. Google Flights gets the whole trip at once: **Find a nonstop flight to Rome in mid-May for two weeks, two adults and two children** opens its results with the dates and the travellers filled in, and Bob says how it read them. Ask about the page in front, such as **What’s the cheapest one here?**, and Bob answers from its text. **What does a wooden clock cost on Amazon and on Etsy?** searches one website after the other and tells you what they show. A website Bob has no rule for opens by name: the planning model gives its address, and Bob accepts it only when every part of the site’s name is among your words. Bob looks at the page after each action, for up to forty of them. What follows from the same view, such as the fields of a form and the button after them, is decided at once, which saves about a second for each action. When something comes up that was not in that view, Bob decides anew. A long page is read in parts, starting with what is in view. On a page whose address says it takes an order, such as **/checkout** or **/payment**, Bob asks before every press. It never types a password, a card number or a security code: those fields are not listed for the model, and at a sign-in form Bob waits for you. The model is told to stay on the site and to place no order unless you asked for one in your own words. A frame inside a page, such as an embedded payment form or an advertisement, stays unread. A box the page opens, such as a new message in Gmail, is read before the rest of a long page. The way Bob found through a page is kept for that website as a flow of its own, described below. A planner that reads pictures also gets a picture of the browser window, as it does for any other window. Chrome, Edge and Brave let a page’s links be pressed only while they serve assistive software, so Bob asks for that while it works in a page. It takes that back two minutes later, so that your next request starts at once, and before it moves a window of that browser. Until then another app that places windows can misplace that one. Each request to the planning model names the browser Bob would work in and, with a page in front in Chrome, Edge, Brave or Safari, that page’s website. Bob does not choose Firefox for work in a page. Real sites differ, so watch the first runs.

Review new voice and typed requests in **Inbox → Master Bob → Call history** on the Mac running the companion. Each call groups its turns under a summary: how many finished, failed or were interrupted, and how long the built-in rules and the model took to read them.

Each turn shows how the request went. You see what Bob heard and when it decided you had finished, the built-in rule or model that read the request and how long that took, every step, every question and pause, and the reply. A turn that went wrong names the first thing that broke above its flow. Choose **Heard**, **Understood**, **Acted**, **Waited for you** or **Answered** to keep one stage, click a part of the time bar, or open a line for its details. **Problems only** keeps the turns that failed or were interrupted. Speech Bob heard and did not act on, such as sound without words, is an entry of its own. Turns recorded before this version show no flow.

Use **Copy turn** to report a problem or **Delete call** to remove a conversation. History is encrypted on this node and visible to its administrator. It contains text, which can be sensitive. Bob omits direct inbox and window readouts and does not store audio.

Try **Open Chrome and open the YouTube website**, then **Search YouTube for sky dive and put the first ten results into Excel**. You can also combine search and export in one command. When fewer results fit than you asked for, Bob loads more of a YouTube page and looks once more. It then saves the ones that fit and says how many it found. Where the page shows no view count or age for a link, that cell stays empty.

For recent videos, try **Search for videos about sketching and put the newest five in Excel**. Bob uses YouTube when you do not name a site. It compares readable English upload ages on the loaded page, using approximate durations for months and years. It skips undated entries and shows the ages in the **Uploaded** column. This cannot establish the five newest videos across all of YouTube.

If Bob pauses before a page read, choose **Open Accessibility**. Enable **Bob Master** in **System Settings → Privacy & Security → Accessibility**, then choose **Resume**. If macOS still denies access after an update, remove the stale Bob Master entry and add `~/Applications/Bob Master.app` again. When a secure field appears during inspection, Bob pauses and shows a guide. Enter credentials directly in the app, sign in and choose **Resume**. Bob repeats the inspection and never replays a submission.

For a ranked list, try **Search YouTube for cat videos and export the ten most viewed videos to Excel with links and view counts**. Bob requests YouTube’s view-count sort and ranks the video links with readable counts on the loaded results page. These are displayed figures such as 1.2M. Check the titles in the saved file. If fewer results than you asked for show a count, Bob saves those and says so.

Try **Open the browser and search for videos about pottery and create an Excel list for me with those videos**. Bob identifies the installed app in the output instructions. When your words seem to name several apps, the one you name as the place is used: in **Put them into an Excel sheet with the view counter**, that is Excel. If the phrasing is unclear, the planner can extract search terms and a quantity from your words. Bob builds the search URL and checks the destination on your Mac.

Paste with **Command-V** or the clipboard button. After a search and export, name the run and choose **Save workflow**. For example, save it as **Research** and type **Run Research with watercolor painting**. Bob runs a new search with the saved destination and count. With Jev or Laya selected, Bob shares result titles with that decision provider to choose the links. Bob saves the file without asking and names it in its reply.

After reading results, try **Open Excel for me and put those links in a table with one row each**. Bob keeps the selected page links in memory for the follow-up. It saves a new XLSX workbook with titles and clickable URLs in Downloads if the selected app supports it, or a CSV otherwise, and opens it in that app. It leaves existing workbooks alone. If the browser exposes no links, Bob cannot build the list from a summary. Name an app that opens no table, such as **Put those links into a new email in Outlook**, and Bob keeps the links as text and types them into that app's window. It also keeps them for the rest of the call, so a later request can use them. **Email the top ten videos to Dana, use my Outlook** opens an email that is written already, with a subject and the links, and enters the name. When several people come up for that name, Bob asks which one you mean: say **The first one**, a family name, a company or **None of them**. Then go on in the same email, also once it is ready: **Make it shorter**, **Only the first five**, **Add that I’ll call tomorrow**, **Change the subject** or **Forget about the recipient**. Bob changes only the text he wrote. What you wrote or changed yourself stays. The email stays unsent. When you name no mail app, the one you have open takes it.

Facts make a table as well. Try **Look up the population of the five biggest cities in Europe and make a table in Excel**, where Bob reads a page first, or **Make a spreadsheet with the planets and their distance from the sun**, which needs none. The planning model writes the table, and Bob saves it as a new workbook in the same way. A cell stays empty where the model does not know the figure, so check the figures before you rely on them. Bob cannot type into the cells of a sheet that is open.

With Accessibility access, Bob can inspect native menus and buttons in Safari, Chrome, Firefox, Edge and Brave. For example, say **In Chrome, select Gilman from the Profiles menu**. Use a unique name. **Open a new Safari window with the Work profile** opens a window for that profile. When Bob has opened a link, from a message for example, **Open it here** opens the same page in the browser window in front.

Bob Master asks before what cannot be taken back, and it asks before it starts, not in the middle of the work. **Don’t send** keeps a draft unsent even if you previously chose **Always allow sending**. **Send it** presses the **Send** button of the message in front, after the usual question. A search page on a booking subdomain can use filters and change currency without a purchase prompt. Bob still checks before booking or paying. When your request asks to send, delete or buy something in its own words, Bob asks once, before its first action: **Allow sending for this request?** Every action of that kind in the request then runs without another question. Choose **Always allow sending** or **Always allow deleting** to stop being asked about that kind. Buying and paying are asked about for each request. An action of such a kind that your request did not name still asks when Bob reaches it: a control whose name says it sends, prints, deletes or buys, such as **Send**, **Print**, **Delete**, **Empty Trash** or **Buy now**. A browser tab never asks, whatever its title says, and neither does a long title, row or link that only contains such a word. A key that is called just **Clear** or **All Clear**, as on a calculator, does not ask either. Bob also asks before it replaces a text of more than 40 characters that a field already holds, before it presses Return in a message box, and before it presses a place it found only in a picture. It also asks before it reads mail and before it runs an Apple shortcut. A question about one control names it and the app, such as **Press “Send” in Mail?** It takes **Allow once**, and **Always allow** for sending, deleting and replacing text, which Bob saves by kind on this Mac. Spending money, a change in System Settings, a place found in a picture and a shortcut take **Confirm once** only. Say **yes**, **always allow** or **no**, or choose a button. Check the active recipient, draft, item and price in the app before confirming. Bob checks available controls again, but an app may hide information. A shortcut can run multiple actions, so review its contents before starting it. Every other press, selection and typed text inside a window runs at once, so that a task is not a row of questions: say **Stop**, press **Control–Option–Escape** or click in the app to halt it. Bob reads the names of controls in English. On a Mac whose language is not English it cannot read a request for these words, so it asks before every press and every Return. The planning model also marks an action it sees as sending, deleting or paying for good, and Bob asks before those too, unless you allowed that kind for the request before it started. Bob keeps those marks with a route it learns, so it asks again each time it repeats the route. A control that sends without saying so in its name, such as an arrow or a button named in another language, is still pressed without a question when the model does not mark it, so watch a task that ends in sending. Bob does not ask before it opens an app or a page, scrolls, reads a window or a page in an app you allowed, or saves the new spreadsheet you asked for. Neither does it ask before a standard Mac action: placing, sizing, minimizing or closing the window in front, changing the volume, opening a page of System Settings or a folder, and hiding or quitting an app. A menu command you name runs at once unless its name says it sends, deletes or buys, or is written in another alphabet than the English one. Use **Bob → Reset saved approvals** to clear what you allowed for good. The separate **Allow inbox checks without asking each time** setting still applies if enabled. Bob cannot grant macOS permissions for you.

Say **Check my unread Outlook emails** or **Read my latest emails in Apple Mail**. This requests up to three recent senders and subjects per inbox, without changing read status. Generic inbox checks use your remembered Outlook or Apple Mail preference. Outlook is the initial default. Bob asks before reading unless you enable **Allow inbox checks without asking each time**. macOS may also request Automation access. Checking all inboxes requires macOS scripting support. If Outlook does not expose inboxes, Bob can separately request permission to read the visible Outlook message list via Accessibility. Select Inbox or All Accounts in Outlook. This mode can include previews, reads up to three visible rows and cannot check hidden accounts or folders. Results stay out of model history.

Open **Settings → Bob Master** on that Mac's node to choose the shortcuts, voice, and planning and decision providers. Built-in commands open apps and run named workflows without a model. For new requests or matching workflows by meaning, choose a saved connection or pool, a model, and its reasoning effort where supported. Ollama is local by default. OpenAI-compatible endpoints can run locally or remotely. Use a Bedrock Converse model ID or a SageMaker endpoint name with the AWS region and an optional AWS CLI profile. SageMaker endpoints must accept a JSON `messages` array and return a Chat Completions-style response. For dedicated decisions, choose Jev, Laya, or OpenAI Decisions. Jev can use a saved TypeSafe AI secret or the existing System AI selection. The provider buttons test saved settings. Use your node's local environment for `OPENAI_API_KEY` or dedicated custom endpoint variables `BOB_MASTER_API_KEY` and `BOB_MASTER_DECISION_API_KEY`. Choose the dedicated variable explicitly for a custom service that requires a key. Use the standard local AWS CLI credential chain for AWS. Configured remote models receive requests and the recent Bob Master conversation.

**Long-term memory.** In **Settings → Bob Master → Long-term memory**, choose a memory model, keep **Use planning model**, or select **Off**. Memory needs **TypeSafe Jev** under **Workflow matching and verification** and a language model. With those configured, Bob can learn from a request like **View my emails in Outlook**. In another call, **Find emails about next week** can use Outlook without you naming it. Say **My email app is now Apple Mail** to change the default or **Forget my email app** to remove it. A specific choice for one task takes priority. Once Bob knows that you use Outlook for your calendar, or Gmail for your email, **Open my calendar** and **Reply to the email from Dana** go there. **Open Apple Calendar** still opens the app that comes with macOS. With **From there**, the work stays in the page or the app in front.

Tell Bob what to keep: **Remember that my brother’s birthday is on the ninth of May**, or say something and then **Remember that**. Bob answers with what it keeps. Ask **When is my brother’s birthday?** and Bob answers from memory. **What do you know about me?** lists all of it, and **Forget my brother’s birthday** removes that fact. Bob keeps no passwords, codes or contact details.

When memory is on, Jev checks the final words of completed requests, including built-in commands, and of requests that failed after Bob had started on them. It flags individual sentences and checks for dictation and requests for privacy. The memory model receives candidate sentences and existing preferences. It decides what to add, update or forget. Automatic updates run after the task, independently of workflow learning. Direct memory requests wait for the update. The planner receives preferences as context. A preference grants no permissions. Bob stores the file encrypted in `bob-master/memory.enc` under the Mac’s Joint Bob data directory. Turning memory off stops both recall and learning and keeps the file. Removing a memory leaves conversation history unchanged.

**Subscription or Realtime.** Choose **Planning → Connection or pool** to keep using your subscription. For the optional OpenAI Realtime API, use an existing machine-level **OpenAI** secret or add **OpenAI Realtime** in **Settings → Secrets**. Choose **Planning → OpenAI Realtime (API)**, pick the model and saved secret, then click **Save settings** and **Test saved model**. **GPT Realtime 2.1 Mini** costs less than **GPT Realtime 2.1** and made more mistakes in our tests. The API is billed separately. When the OpenAI account has no credit left, Bob says so and names its billing settings. Bob opens the connection on your first words, so the request finds it ready. When the model gives no sign of an answer for eight seconds, drops the line or returns a plan Bob cannot use, Bob asks it once more. With Gemini, the next Gemini Live model on your key is asked. While Bob works inside an app, each decision goes to this model with a picture of that app's window, so it sees what you see: it tells apart controls that share a name and reads a misheard name off the screen. Pictures need Screen Recording access, which you allow once from **Bob → Permissions → Let Bob read windows without labels**. A request never raises that prompt, and without the access Bob works from the controls alone. macOS also confirms an app that takes pictures of windows in a dialog of its own, with the app's first picture and again from time to time. Bob takes one small picture of the desktop without any window when it opens and throws it away, so that this dialog comes then and not in the middle of a request. When Bob cannot take a picture, the decision's line in **Inbox → Master Bob** says why. Each decision takes about a second and costs about one cent at list prices. For **Google Realtime (Gemini Live)**, add a **Google AI Studio** key in **Settings → Secrets**, then choose it under **Planning** with one of the Gemini Live models. It sees the window the same way and answers as fast. Google limits what each of these models reads in a minute, and a busy minute can reach that limit. Bob then goes on with another Gemini Live model on the same key until the minute is over.

Try **Bring up Notes followed by Calendar**. Connections, pools, Ollama and OpenAI-compatible streams can deliver separate JSON actions. Realtime uses a structured function call per request. Bob can open a requested app, supplied website or Bob view, or carry out a standard Mac action, as soon as the action is complete. Models that return one plan still work. Stopping cancels remaining actions. Already opened windows stay open. Actions inside an app still use current controls and the usual approvals.

**On-screen guidance.** Ask **In WhatsApp, point out the New Chat button** or **Show me where to search in Finder**. Bob brings the allowed app forward, reads its window with your planning model and shows one instruction. A teal outline marks the suggested control when Bob can locate it. You keep the keyboard and mouse. Bob leaves the action to you. To display your own words, type **Show on screen: Review the recipient before writing.** A message can contain up to 240 characters. The card disappears after 12 seconds, when you change apps or when you start another request. Press **Control–Option–Escape** to clear it sooner.

**WhatsApp on Mac.** Try **Search WhatsApp for train tickets** to see matches, or **In WhatsApp search this chat for dinner plans** to search within the open conversation. Bob leaves search results open. A request to open a particular chat goes on to check the matches. Opening a chat may mark messages as read. Check the name and draft before you approve sending.

To work inside an app, choose a planning model and grant Bob Master Accessibility access. Say **In Calendar, find my next team meeting** or **Use Excel to sort this sheet**. All supported Mac apps are enabled by default, including after an upgrade. To restrict access, turn off **Allow all supported Mac apps** in Desktop permissions, save settings and reopen Bob Master. Choose **Bob → Allow an app…** in the Mac menu bar to add an app to your list. Bob can inspect the focused window and app menus, read labels, press controls, select rows, adjust values and fill labeled fields when the app exposes those actions. With its first look it reads the names of all commands in the app’s menus, so it goes straight to the right one. A short request that one of them does, such as **Show the grid** or **Make this bold**, runs that command at once, in any app. A slider goes to the number you name, as in **Set the opacity to 40**. A field, a menu or a box to tick without a name of its own goes by the text beside or above it. It checks the window after each action. An action that does not work goes back to the planning model with the reason, and Bob looks for another way. Text that may have been typed is never added a second time, and nothing that asks you first is tried again. When an app takes no notice of what Bob does through Accessibility, Bob falls back to the keyboard and the mouse: text a field does not take is typed as keys, after a real click into the field when it takes no focus, and a press that changes nothing gets one real click at the control’s place when a picture shows the window as it was. Without pictures Bob sends no such click, since a press can work without changing the controls Bob can read. An entry of a list that stays open after the press gets the click either way. The keys go to that app only, while it is in front. The click goes through the screen: the pointer moves to the control and stays there, and Bob sends the click only while that place belongs to the window it works in, or to that entry. Bob types nothing into a password field and sends no real click to a control that sends, deletes or pays. An app that answers a press late or with an error is judged by what its window shows afterwards, and Bob looks again for a few seconds while an app is too busy to be read. It stops after three actions in a row that change nothing, after forty actions in one app, or when it cannot identify the target. Saved app tasks inspect the current window on every run.

**A job with many entries.** Say **Search my email for the invoices of September and put them into one email to robin@boats.example**. Bob works out the steps once, searches, reads the list down to the first day you name, marks every entry you mean and goes on with all of them at once. It compares the days itself. An email that lies in two folders goes along once; when you move, flag or delete, every copy counts. An app can add results late, so Bob reads the list a second time before it goes on. At the end it names what it took. The email stays open and unsent, unless you say **and send it**. You can say all this in one sentence or bit by bit, and after you stopped it, **go on** takes it up again. It is the same in other apps. In Finder, say **Put the invoices from October into a new folder called October invoices**, and then **Now compress that folder** or **The same for September**: Bob knows what is done already and does only the rest.

One request can work in several apps, one after the other: **Take the links from this sheet and put them into a new email in Outlook**. In each app Bob is told what it did before and what follows, and does the part that belongs there. When something Bob opens comes up in another app, such as an attached Word file, the work goes on in that app. You do not have to name an app that is open: **Write an email to Dana saying the build passed**, **Add these links to my open draft** or **Search YouTube for dogs and put the top ten in a spreadsheet** goes to the mail or spreadsheet app you have open. For that, each request to the planning model carries the names of your open apps, without browsers. When no open app fits, Bob asks which one to use. This needs **Allow all supported Mac apps**. It can read the text of a window and keep it for the next app, and it types text into a draft, a note or a document without replacing what is there. Two controls with the same name are told apart by where they sit in the window, such as **Search · top right**. An app that builds its window with web technology, such as a Safari web app, is read like any other. A window with more than 200 controls is read as far as three seconds allow. Bob lists 200 of them, 160 of a web page, and looks a little further for fields to type in, such as the text of a mail draft.

**Apps that draw their own window.** 3D programs, film editors, slicers for 3D printing and others tell macOS little or nothing about what is in their window. With a planning model that reads pictures, Bob works there the way you do: it looks at the window, clicks, drags, scrolls, presses keys and fills in numbers, several moves at a time, and looks again. Say **Slice the plate**, **Set the layer height to 0.12** or **Go back to the prepare tab**. The pointer moves while Bob works this way, and the app has to be in front. Your Mac reads the words in the window at full size, and they go to the planning model with the picture, so that small print is not misread. Bob clicks a place only while the window still shows there what the model saw. A button that sends, prints, deletes or pays by what it says in the picture is asked about first. When the app itself asks something your request does not settle, such as whether to save or to change a number, Bob passes the question on to you, and your next words answer it: **Press Adjust**. When a notification or another window lies over the place, Bob names it and stops. Before Bob says that something is done, your decision model checks that against what the picture shows.

For Blender, Bob also knows the keys that add, name, move, size and turn simple objects. **Build a small house** makes walls, a roof, a door and windows as parts of their own, and **Add a mailbox** or **Show it from the other side** goes on from there. A view is turned by one step at a time: say **more** to go on. Colours and materials stay yours to choose: the buttons for them are too small for Bob to see.

While Bob works inside a window, a click or a drag outside Bob pauses the next action. Moving the pointer or scrolling does not. Opening an app or a page, a menu command and scrolling never pause for the mouse. Choose **Resume** to continue or **Cancel** to stop. Bob then looks at the window again and goes on from there, so what you typed or changed stays. In a conversation you can also say **yes** or **no**. Words you type while Bob works count like spoken ones: **Never mind** stops the work, an answer goes to Bob’s question, and anything else is added to the request. When a press leads back to the same view, Bob looks for another way, and at the third time it stops and tells you. When Bob encounters a secure field while inspecting an app or the requested page, it mutes voice capture. Sign in directly in the app, then choose **Resume**. Unmute when ready. Bob can’t undo a command already sent.

Try **In WhatsApp, find Work Notes** to use the installed Mac app. Check the chat and draft before approving any send. Bob can fill an empty unlabeled text area exposed by the app. A way it learns ends before that field.

During a task in an app you allowed, Bob shares window text, menu items and control labels with your selected models without asking each time. With all supported apps allowed, the planning model also gets the names of the apps you have open. If you configure a decision model, it gets the same evidence after each action that changed something, while the planner chooses the next one. When it finds your goal reached and the planner would go on, the planner has to look again. It also checks that evidence before Bob reports a completed action, unless the planning model saw the window in a picture or the request goes on in another app. A clear no sends the planner back to what is missing, and ends the task if the planner insists. An uncertain answer, or none within four seconds, leaves the planner’s word standing, unless the last action changed nothing Bob could see. A saved workflow that ran without the planning model needs a clear yes, or the planner looks at the window. The decision model also checks a question of the planner: when it asks you for a step Bob can do, such as opening a menu, Bob does that step. These can include private content. Secure fields are skipped. Of an entry of a list that speaks of a password, a code or a card, the models get only the text before that, such as the sender and the subject. When Bob works in a browser’s window, the controls and text of the page in front are shared too, without the fields for passwords, card numbers and security codes and without frames inside the page. A planner that reads pictures also gets a picture of the window Bob works in, a browser’s window included, with everything visible in it. In an app that draws its own window it gets the words your Mac reads there too. To keep the text of an app away from a remote model, choose a local model, or turn off **Allow all supported Mac apps** in **Settings → Bob Master → Desktop permissions** and leave that app off your list. What Bob asks first is listed above. Custom interfaces can omit accessible controls. A changed window alone cannot prove that an external operation succeeded. Check the result before retrying an uncertain action.

On macOS 14 or later, say **Read the visible text in Calendar**. This needs Screen Recording access. Choose **Bob → Permissions → Let Bob read windows without labels** once. A request never raises that prompt. Bob reads the focused window locally and keeps the result out of model history. When Outlook scripting and message rows are unavailable, Bob can offer the same local scan for recent mail if Outlook is enabled. It cannot identify unread messages reliably from an image.

For interactive tasks, a planner that reads no pictures can request a visual check when Accessibility labels are missing. With Screen Recording allowed, Apple Vision reads the target window on your Mac. Only recognized text and control information go to your configured models. When the window cannot be read that way, Bob goes on with the controls it can read. Avoid inspecting private content. Bob can click a unique text label after rechecking its location, or send Return, Tab, Up or Down to a supported focused control. An unexpected window change before input triggers one fresh check. Unconfirmed actions stop the run. Ollama and OpenAI-compatible endpoints can stream one complete desktop action at a time.

**At the limit of the model.** Google AI Studio allows a number of tokens per minute for each key and model. When the Gemini Live model you chose reaches its limit or takes too long, the next one on your key is asked, and then Google’s quick text models. Only when all of them are at their limit does Bob say that it waits, and it goes on by itself after some seconds. The waiting does not count towards the time a request may take. [On the free tier](https://aistudio.google.com/docs/rate-limits) Gemini 4 Live allows 65,000 tokens a minute, which is about four decisions about a window, and 250,000 with billing turned on. [Google’s terms](https://aistudio.google.com/docs/terms) also let it use what a free key sends to improve its products, and people may read some of it. So turn on billing in Google AI Studio for the key Bob uses.

**Test an app.** Try **In Calculator, test 2 plus 3 and verify the display reads 5**, or **Explore the filter menu in this window and describe how it works**. Bob can report the expected and actual results, cite visible controls and list the steps it took. Only such a request ends with a report. A sum or a question ends with its answer. Try **Run that test again** after a fix. Tests operate the real app. Use disposable data. See [testing, comparing apps and preparing a bug report](docs/bob-master-app-testing.md).

**Let Jev look at the window (experimental).** With Jev as the decision provider, turn on **Settings → Bob Master → Let Jev look at the window Bob works in**. When the control a task needs has no label Bob can read, such as an icon the app draws itself, the planner describes it in a few words and Jev looks for it in a picture of the window, first in the whole window and then in a close-up. Bob rings the place on the screen and asks before it presses there. Jev's reading of pictures is not production-ready, so expect misses. The picture goes to TypeSafe AI and needs Screen Recording access from **Bob → Permissions**.

Try **Click New Layer in Sketch Book** with the name of your app and an exact button label. A unique match skips the planning call for that action. Saved tasks can reuse a sequence of native actions by matching each control’s role, label and state again. A mismatch returns control to the planner. Bob saves the goal alone for visual clicks. For a learned field value, use **Run art search with rivers** to supply a new value.

### Built-in flows for your apps

Bob Master comes with about 1,750 flows for more than 110 apps and websites, Joint Bob among them: Spotify, Apple Music, Excel, Word, PowerPoint, Outlook, Apple Mail, Gmail, Teams, Zoom, Slack, WhatsApp, Photos, Finder, Safari, Chrome, GitHub, eBay, AliExpress, LinkedIn, X, Facebook, Figma, Kayak, Bambu Studio, Onshape, Tinkercad and more. A flow is something the app already offers: a menu command, a shortcut, a search typed into the app's own search field, a link the app opens, or a page of a website. A request that matches a flow runs at once, without a model: **Play Miles Davis on Spotify**, **New tab**, **Insert a table** with Word in front, **Mute me** with Zoom in front, or **Show the costs** for Joint Bob.

- The app in front needs no name: **New sheet** works with Excel in front. Name the app to reach another one: **In Outlook, flag this email**.
- With Jev as the decision provider, other wordings find the same flows, such as **I want to hear something by Nina Simone**.
- Jev also reads the words a flow or a search takes, so no fixed pattern decides them. **Search YouTube for red shoes for me** searches for *red shoes*, and **Search Google for a recipe for chocolate cake** searches for the recipe and not only for the cake. Signs that belong to a word stay with it, as in **C++ tutorials** or **a $100 gift card**. When Jev is not sure which words you meant, or your request asks for more than the flow does, the planning model reads the whole request. In a request of several steps, such as **Search YouTube for dog videos for me, then open Notes**, Jev reads the words when it is sure of the whole plan. Otherwise, and with no decision provider, the words after the command are taken as they stand.
- When the app has no such command at that moment, Bob works in the window as before, so a flow does no worse than no flow.
- A switch goes the way you say. For **Mute me**, **Hide the sidebar** or **Turn off shuffle** Bob uses only a command the app titles for that way, such as **Mute Audio** or **Hide Sidebar**. Where an app has one command or one shortcut for both ways, Bob looks at the window first, which takes longer, so that **Mute me** never unmutes. **Toggle the sidebar**, or **Sidebar** alone, turns it over.
- No flow sends, deletes or buys. A flow can start a new email or a search. Sending, deleting and paying stay with the work in the window and the questions it asks.
- **Play**, **Pause** and **Next song** press the Mac's media keys, so they reach whatever is playing.

Search **Settings → Bob Master → Workflow library** for an app or a word to see its flows. Each app is one topic file in `scripts/bob-master/flows/apps`, in the format of Joint Bob's memory topics, with an `INDEX.md` beside them. To add a flow, add a line to the app's topic and run `npm run test:file -- test/bob-master-app-flows.test.ts`, which checks every wording of every flow.

### Find your way around Joint Bob

Say or type **Show the Joint Bob map** in Bob Master. The signed-in page lists its current destinations, Team tabs and available settings. Pick a row and choose **Open**. You can also name a destination directly. These lookups work with **Built-in commands only**.

| Try saying | What opens |
| --- | --- |
| Open Joint Bob Inbox | The Inbox column |
| Open project Atlas in Joint Bob | The matching project or a choice of matches |
| Find my most recent conversation about invoices in Joint Bob | Matching titles with the most recent first |
| Open the project I worked on yesterday in Joint Bob | Projects with conversations last updated yesterday, using the browser's local day |
| Show me what the Atlas team learned in Joint Bob | The team's Memory tab |
| What's running and what needs me? | Current running and waiting conversations across projects |
| Which scheduled tasks failed today in Joint Bob? | Recent failures available on the Automations page, including failed attempts before a retry |
| Open Joint Bob Voice settings | The Voice section |
| Where do I change my default model in Joint Bob? | The settings search for “default model” |

For the local node, keep Joint Bob visible and signed in as administrator on this Mac at localhost or 127.0.0.1. The installed web app takes priority over browser tabs. If no window is available, bring the right one forward or choose **Open sign-in**. Sign in there and choose **Resume**. When several browser sessions are visible, keep only the intended one visible. A custom remote address still opens in your default browser. Call history records the request. The companion receives a delivery acknowledgement. Results and choices stay in Joint Bob.

A unique exact name can open directly. Pick from the list for partial matches or duplicate names. A project name that dictation wrote by its sound still opens its project, and so does the start of a name that only one project has. When no project matches, the list shows every project with the closest names first. Search covers titles visible to this node. A conversation updated again today will no longer count as last updated yesterday. Automation failures cover the available recent history. Unrecognized destinations open workspace search, where **Ask Bob** prepares a question for you to review. Navigation cannot submit a message, run an automation, delete an item, buy anything or change a setting.

### Workflow library

Search **Settings → Bob Master → Workflow library** by app or tag. The list also names the apps with built-in flows, and a search shows what Bob does in an app. Try **Run YouTube links Excel with glass blowing** or **Run Search field in Notes with glass blowing**. Only installed, permitted apps are eligible. Every desktop input still needs confirmation. A field template needs an unambiguous matching control.

Bob learns flows by itself, in every app and on every website it works in. When it completes a request that it had to work out in an app's window or on a web page, the planning model names the job and says which of your words change from one such request to the next, such as the recipient and the subject in **Write a card to Dana Levi about the spring fair**. Bob keeps its way through the window, with places for those words. The way through a web page is kept for its website and used only there. A later request of the same kind, however you word it, goes the same way with the new words: Jev picks the flow and reads the words, and the planning model does where Jev is not sure. The panel says which flow Bob learned, or why it kept none. A search that fills a spreadsheet is still named by code, with no model.

Bob also notes how an app or a website works. After a request that took some looking around, or one in which something did not work, the planning model writes down what Bob found out there, in a sentence or two, such as **The theme is in Settings under Look, not in the View menu**. The next request there comes with these notes, so Bob needs fewer tries. Nobody has to describe an app to it first. The panel shows what Bob noted.

Bob remembers where things are as well: what a tab, a panel, a menu or a box holds, and what has to be opened to get there. **Let the text run in two columns** then opens the panel with the columns at once, instead of a search through one panel after the other.

**Learn an app.** Say **Learn this app** or **Learn Keynote**, or choose the app in **Settings → Bob Master → What Bob has learned** and press **Learn**. Bob goes through the app's panels, tabs, menus and settings, remembers what each of them holds, and closes them again. That takes up to two minutes and needs **TypeSafe Jev** under **Workflow matching and verification**. In an app with documents Bob works in a new, empty one of its own, puts a table or a shape into it to see the settings they have, and throws it away afterwards. It types nothing, and it presses nothing that sends, deletes, prints, saves or buys. A panel or a ruler it switched on goes off again. Bob takes no tour of a password manager. A click anywhere stops it, and so does **Stop**. Websites are learned while Bob works on them.

**Settings → Bob Master → What Bob has learned** lists each app and website with the jobs Bob can do there again, its notes, and where the controls are. **Remove** drops one of them, and **Forget** drops all that Bob learned in that place.

- Learned flows stay on this Mac, encrypted, in `bob-master/flows` under the node data directory. They are never added to the repository or to a release, and never sent to another machine.
- The words Bob typed are not kept: they become places for values. Something named after words of yours that Bob typed nowhere, such as an event in a calendar or a folder in a list, is kept as a place too and found by your words the next time. A flow ends before text Bob composed itself, before a result Bob picked after it typed your words, before something listed in the window that neither your words nor the flow's name name, such as a message, a file or a link, before a place Bob found only in a picture, and before any step that sends, deletes or pays. When Bob worked a detail out in another way, such as the day of **next Friday**, the flow ends where your words stop carrying it. From there Bob works in the window, as it does for any request.
- A learned flow serves as far as your words go. When a request does not name one of its values, Bob follows the flow up to the first action that needs that value and goes on in the window. In a longer request, such as links that go into a new message, the flow does the part in its window.
- A learned flow holds work in windows, with the app, the folder, the command, the keys or the page that work starts from. A page is kept only when its address holds none of your words outside the place of a search. When links go into an app, Bob keeps the work they went into: after **Put the top five into a new email**, it knows its way to a new email. A step beside the work, such as the volume or the place of a window, is left out. A request that also took a step of another kind, such as a link an app opens itself, is not kept.
- When the window no longer matches a learned flow, Bob looks at the window and goes on from there, so a learned flow does no worse than none.
- No flow is learned from a failed or interrupted request, or from a request with text that Bob masks in its history, such as a password or a key.
- A newer way to do the same job takes the place of the one Bob kept.
- A note says how a place works and nothing about you. The planning model gets the controls Bob used, without what it typed and without the entries of lists. A note with a text that was typed or a name from your request is dropped, and so is one in which your decision model finds something of one person. Notes stay on this Mac, encrypted, in `bob-master/places`, at most forty for an app or a website. The names of the controls behind each panel are kept there too.

Turn off **Learn from the work Bob does on this Mac** to stop learning and the use of what Bob learned. This leaves existing files in place.

Bob Master uses the topic files, index and search code used by Teams, in a separate folder under the node data directory, `bob-master/flows`. Local steps are encrypted. The release includes generic templates in `scripts/bob-master/flows`. To regenerate them in a checkout, run `npm run build` and `node scripts/bob-master/share-flows.mjs`. The generator works from a closed list of public app and field capabilities. It never reads conversation history or local workflows. GitHub releases distribute reviewed templates. Installed nodes never upload a user's workflows.

Name a completed run in the panel and choose **Save as workflow**. Bob Master turns a single repeated field value into an input parameter. You can also use **Add example** in the settings workflow editor to create a named sequence. A decision provider can choose a saved sequence for a paraphrased request. Steps stay in their saved order. Running apps are skipped on launch steps, and `ifMissing` on an Accessibility action skips that action if the named control already exists. `expect` checks a control's presence or exact text. A workflow can ask for one value with `{{input}}` and accept it when you say `Run <workflow name> with <value>`. Desktop input uses exact Accessibility labels in enabled apps and asks before each press or text change. Use Joint Bob’s managed browser for interactions within a page and sign-in. Bob Master can open a website in Safari but cannot select a Safari profile or fill a website from a desktop workflow.

## Saved commands

Add named prompts in **Settings > Commands**, then save settings. The machine owner's saved commands are automatically available on its twins, including commands saved before pairing. No sharing settings are needed. Other local accounts' commands stay private. Use **Share…** on a saved command to select additional clusters, machines, workspaces, projects, or individual conversations. Received commands are read-only. Other cluster machines receive commands only through explicit sharing. Shared commands are synced into each recipient's database and remain available when the owner is offline, including after a recipient restart. Saves notify connected recipients; startup and background sync catch missed changes without opening the picker. Edits, deletions, and revocations reach offline recipients when they reconnect. Leaving a cluster, unpairing, or blocking a node removes access locally; rejoining or re-pairing cannot revive an old grant.

In a conversation, the **Custom commands** icon beside Send shows up to five recent selections for that project. Use **+** in the picker to save a new named prompt without leaving the conversation; saving never changes or sends your draft. Type to search all available command names, including shared ones. Results rank by name match and accept abbreviations; hidden prompt text is not searched. Use ↑/↓ and Enter, or click a result, to replace the chat draft with its prompt. Nothing is sent until you choose Send. The existing saved-commands keyboard shortcut opens the same picker.

## Skills and resources

In **Settings > Resources**, enter absolute global skill paths such as `/Users/alice/my-skills`, then save settings. **Sync local skills** explicitly publishes complete skill directories to `<Joint Bob home>/.agent-resources/shared/skills`; it does not watch local folders. Sync again after every local edit. Sources remain untouched, matching shared skills are backed up under `<node data>/agent-resources-backups/<operation>/` and replaced, and removing a source does not delete its shared copy.

In **Resources > Skills**, use **Share…** to choose clusters, machines, workspaces, projects, or conversations. Workspace, project, and conversation selections limit skill loading to those contexts on the owning node. On a receiver, a broader machine or cluster grant makes the skill available across that machine. No selection leaves an owned skill local-only. Scope grants reach another machine only for projects already shared with it. See [selective skill sharing](docs/skill-sharing.md) for updates, revocation, and native-discovery limits.

Selective sharing uses authenticated node requests. Use **Reload skills** to refresh idle Pi conversations; busy sessions and failures are reported. Previously read instructions cannot be removed from a conversation's history. Claude starts a process per turn and sees changes on its next run.

Skills can execute their included instructions and scripts. Publish only trusted folders, especially when sharing with paired nodes.

## Secret accounts

Secret accounts hold named environment variables encrypted with the node key. Attach an account to a workspace, project, or conversation. More specific scopes override less specific scopes one variable at a time.

Existing Pi, Claude, and Kiro conversations pick up environment-secret attachments, rotations, and removals on their next shell command, even during a running turn. Processes already running keep their environment. The account list sent to the model and website credential snapshots refresh on the next message. Sharing an account with a node makes it available to attach there; it does not grant every conversation access.

For GitHub, choose an API token, an SSH key, or a GitHub App installation. For the App, enter its App ID, installation ID, and downloaded RSA private key in **Settings → Secrets → GitHub**. Install the App on the repositories it needs and grant the required repository permissions (for example, Contents for git push and Pull requests for reviews). Joint Bob exchanges a signed JWT for a short-lived installation token, renews it for new agent turns, and exposes the token to `gh`, git HTTPS, and the GitHub review UI. The private key stays encrypted at rest and is not exported to agent shells. GitHub Apps cannot act as a user outside their installation permissions.

For website sign-in, create a **Custom** account such as `Mobile`, set Website origin to `https://mobile.com`, and add `LOGIN_USERNAME` and `LOGIN_PASSWORD` value fields (plus any additional named values the login needs). Attach it to a workspace, project, or conversation. Those scopes grant automatic sign-in across their conversations; more-specific scopes override individual variables, but only within the exact origin, including its port. Subdomains and path prefixes do not match. The agent receives only the selected effective account through `login-fill SELECTOR ACCOUNT_ID VARIABLE [--profile ID]`; values are encrypted at rest, snapshotted for each message, never exported to the shell, and never placed in commands as plaintext.

Website sign-in uses the ordinary page: the agent inspects, fills, submits, and verifies the login, but arbitrary sites are not guaranteed to accept it. MFA, CAPTCHA, and rejected passwords stop for a human without retries or bypass attempts. Credentials are necessarily supplied to the trusted page at the user-authorized origin and may be read by that page's scripts or a privileged local host.

Website-bound accounts reach twins automatically like other owned accounts, and keep their origin binding on every node: the receiving node never exports their values into the shell and fills them only through `login-fill` at the bound origin. Each node's agent signs in on its own browser profile; profiles themselves never replicate. An authorized paired browser can also receive an ephemeral fill from an account that stays node-local. Moving an agent to a node without the account does not grant access. Clearing Website origin turns the account back into ordinary environment credentials, with the same twin and cluster sharing rules. Workspace, project, and conversation attachment changes follow owned accounts to twins. Receiving an account alone does not attach it to every conversation. Secrets never use filesystem synchronization. Existing manually signed-in browser profiles remain usable without Secrets.

## Conversation browsers

Browsers can run on a different machine from the conversation's agent. New sessions use the browser-session machine override, then the conversation override, then the Settings default. For a project shared in a cluster, the Settings default is this machine's choice for that cluster in **Settings → Browser**, else the cluster default from **Settings → Cluster → Browser machine defaults**. Projects in no cluster, or whose clusters have no default, use the **Default browser machine** in **Settings → Browser**. Choices in **Settings → Browser** apply only to the machine where they are made; a cluster default applies to every member. Existing sessions and login profiles stay on their original machine. Ubuntu and macOS are supported. Other systems can use an explicit browser binary or Playwright Chromium when available. No desktop or monitor is required. Existing default-executor settings are retained. Update both nodes before using cross-node browser control.

Installing or updating Joint Bob downloads the pinned Playwright Chromium unless `JOINT_BOB_BROWSER_EXECUTABLE` is set. Bob prefers its bundled Chromium and never uses the machine's personal browser profile, even if it falls back to an installed browser binary. Browsers are never installed at runtime. On Ubuntu, Chromium also needs system libraries, which require sudo; install them from the installed app, as the user that runs the service:

```bash
cd ~/.local/share/joint-bob/app
./node_modules/.bin/playwright-core install --with-deps chromium
```

Installing system libraries may request sudo. For an existing browser in a nonstandard location, set `JOINT_BOB_BROWSER_EXECUTABLE=/absolute/path/to/chrome` in that node's `~/.joint-bob/env` and restart its service. Settings checks installed executables; starting a browser reports missing libraries or launch errors. It never downloads software outside installation.

By default, Bob launches its dedicated browser in graphical mode when the single-user service runs in a macOS desktop session or has a Linux X11 or Wayland display. A separate Bob-owned Chromium window can appear on that desktop; the conversation viewer still works. Without a desktop or in multi-user mode, Bob runs headless. Set `JOINT_BOB_BROWSER_DISPLAY=headless` in `~/.joint-bob/env` to suppress native windows.

On a single-user Ubuntu Server, install `xvfb` and `xauth`, set `JOINT_BOB_BROWSER_DISPLAY=virtual` in the same file, and restart the service to try the private virtual display. Each graphical Chromium session gets an authenticated X display with no TCP listener. No desktop environment, logged-in desktop user, or separate remote-desktop port is needed. The existing embedded viewer and sign-in handoff are unchanged. Graphical mode does not guarantee that a site will accept the session.

1. Open **Settings → Browser** and select this machine's default browser machine and, optionally, its choice per cluster. Set shared cluster defaults in **Settings → Cluster → Browser machine defaults**. Check installed-browser capability; unavailable machines do not trigger a fallback.
2. Open a conversation and choose **Browser** in its toolbar (under **⋯ More chat actions** when collapsed). Keep **Use Settings default**, or choose a conversation-specific browser machine. When starting an account, keep **Use conversation setting**, or choose a machine for that browser session. Create a named profile or open an existing one. Use the account picker to view another account without closing the first.
3. Watch beside the conversation or choose **Open in tab**. **Take control** pauses agent browser input. **Resume agent** hands it back.
4. **Close viewer** leaves the browser running. **End browser** closes only the selected account's tabs; other accounts remain running. Closing a viewer while under human control leaves the agent paused.

After signing in again, the same user can resume control. From another node or login identity, **Take over control** explicitly replaces the previous human controller. Inputs from that older controller are then rejected. The same logical conversation keeps its browser when switching among Pi, Claude, and Kiro.

When any running browser shows a common visible password or username-first form without matching origin-bound Secrets, or a visible login challenge, Joint Bob opens a persistent sign-in panel beside that browser's conversation, in the same slot as the **Browser** panel, for that conversation and profile. This works across projects and background conversations, including Pi, Claude, and Kiro sessions and browsers displayed in the board or the control center; no conversation must be actively selected. Matching ordinary Secrets remain automatic, and Secrets are not required for manual sign-in.

Sign in through that panel, then choose **Done**. For an automatic handoff, Done checks that the visible login or challenge is gone and that a nonempty ready page remains, on whatever site sign-in ended; it then hands control back on the human's confirmation. This is not a guarantee of authentication or a bypass of site security, so the agent reinspects the authenticated state. An explicit `requestLogin` can provide a site-specific positive marker. Dismissing the panel with Escape, opening the manual **Browser** viewer over it, or restarting never resumes automation; open the requesting conversation's **Browser** panel to finish. Custom controls and unrecognized challenges require the agent to request an explicit handoff, so arbitrary sites are not guaranteed to work.

Tabs, popups, JavaScript dialogs, keyboard input, scrolling, file uploads, downloads, and saved logins appear in the viewer. Uploads support up to 25 files and 20 MiB total per operation. Agents can also upload directories through the CLI. Click the remote file input before selecting files in the viewer. Tab moves focus out of the remote image; use Send Tab to send it to the remote page. Mouse dragging, IME composition, and OS-native authentication prompts are not supported.

Browser `localhost` is the browser machine, not the agent machine. All website traffic uses the browser machine's network directly, including HTTP, HTTPS, and WebSocket connections. Private addresses must be reachable from that machine. The authenticated relay carries agent commands, viewing, control, and downloads; it is not a website proxy. HTTPS reverse proxies must support viewer WebSocket upgrades, as for chat. If the chosen machine is unavailable, commands report an error rather than run on another node.

Each named profile has separate cookies, local storage, IndexedDB, service-worker data, and browser-managed authentication keys. Sign in directly through **Take control**, then **Resume agent**. Browser data saves automatically; no password collection or Settings → Secrets account is required. Password saving in Chrome is disabled for new profiles. One profile can contain several websites; create separate profiles for different accounts on the same website. Keep sensitive accounts in separate profiles: granting a profile gives that conversation access to every website signed in within it. A conversation can run multiple profiles at once, and a profile can belong to only one running or restore-pending conversation at a time; end it there before opening it in another conversation.

A profile is a durable, node-owned entity: its metadata and shares live in node-local SQLite, its login data in the native profile directory on that machine, and it never replicates or fails over to another node. A conversation on any machine that a profile is shared with opens it on the profile's machine through the relay. Which conversations may open it is decided by its **shares**; one profile can carry several at once:

- **This conversation**: only the named conversation, on whichever machine it runs. A new profile is shared with exactly the conversation that created it, whether the agent named it or you created it in the viewer. Until you share it further, it does not appear on other machines, twins included.
- **Project**: every conversation of a project, on any machine. A share can also be pinned to one machine.
- **Workspace**: every project in one machine's workspace. Workspaces belong to their machine, so the share names it, for example "Personal on Mac".
- **Machine**: every conversation on one machine.
- **Cluster**: every conversation on every machine in the cluster while both it and the profile's machine are members.

**Settings → Browser → Profiles** lists every profile this machine can see across the cluster: this machine's own profiles, plus those shared with it by other machines. Each row shows the profile's machine, the sites its tabs have used, who it is shared with, and whether a conversation has it open. Changes go to the profile's machine. The profile's machine and its twins can share, rename, close, and delete a profile; other cluster members see a read-only row. **Close there** ends the browser in whichever conversation has it open, so another shared conversation can open it.

The conversation viewer's **Access** panel offers the same shares for this conversation, its project, other conversations, and every conversation on the profile's machine. Agents list and start only profiles shared with their conversation, see each profile's machine, sites and state, and route `start --profile ID` to its machine. Humans keep manual control of a paused browser, and removing a share immediately pauses that conversation's automation and hides live page details from its agent status while the session can still be closed. Deleting a conversation removes its conversation shares; the profile entity, its other shares, and its login data remain.

Upgrades never widen access. Old "All projects (global)" grants become **every conversation on this machine**. The old per-profile cross-node toggle is gone: grants on profiles it kept off the relay are pinned to their own machine, and grants on profiles it allowed keep their reach.

Profile metadata, recovery intent, and download records stay in node-local SQLite. Chromium owns its native files under `~/.joint-bob/browser/profiles/<profile-id>`, with owner-only directory permissions. **Native profile files contain sensitive authentication data and are not encrypted by Joint Bob. Use disk encryption, such as LUKS on Ubuntu or FileVault on macOS, to protect them at rest.** Never put these files in Git or in a synchronized folder. Existing encrypted saved-login snapshots import once when explicitly opened; afterward the native profile saves changes automatically. Existing Settings → Secrets credentials remain optional for other tasks.

Deleting a profile removes its local browser data, but requires ending its running or restore-pending session first. To revoke a WhatsApp linked device, also unlink it from the phone. Removing local files is not a server-side account revocation.

New Pi sessions, subsequent Claude runs, and Kiro's generated conversation profiles receive the browser CLI automatically:

```bash
node "$JOINT_BOB_BROWSER_CLI" start https://outlook.office.com/mail/ --name 'Work Outlook'
node "$JOINT_BOB_BROWSER_CLI" start https://web.whatsapp.com --name 'Personal WhatsApp'
node "$JOINT_BOB_BROWSER_CLI" profiles
node "$JOINT_BOB_BROWSER_CLI" snapshot --profile PROFILE_ID
node "$JOINT_BOB_BROWSER_CLI" evaluate 'document.title' --profile PROFILE_ID
node "$JOINT_BOB_BROWSER_CLI" screenshot /tmp/browser-check.png --profile PROFILE_ID
node "$JOINT_BOB_BROWSER_CLI" close --profile PROFILE_ID
```

Browser tokens authorize only the issuing conversation. Existing Pi sessions must be reopened to receive new tool instructions. Ordinary browsing and real-account sign-in stay on the CLI. Joint Bob's documented automated browser tests may launch native Chrome/Playwright only with disposable HOME/data directories, synthetic test accounts, loopback fixtures, and cleanup of test-owned browsers. They must not use real credentials, production data, or existing user/browser profiles. This exception does not permit manual/live-site browsing or bypass human takeover. Executor-specific tests still use the provided CLI. See `TESTING.md`; do not infer this exception for arbitrary repository scripts. Agent assertions can use `evaluate` and inspect its result.

Use `--profile ID` on account commands when multiple profiles are running; ambiguous requests fail rather than choosing an account. `profiles` lists the accounts granted to this conversation, including cold profiles that have not run yet. To use profiles stored on the homeserver, select homeserver as the browser machine; the conversation's agent and human viewer can stay on your Mac. `start --node NODE_ID --name LABEL` overrides the browser machine for a new profile. Use `status` to discover machine IDs. Existing-profile commands remain pinned to that profile's owner, independent of later default changes, and a bare `start --profile ID` finds that owner itself — no fallback machine is ever chosen. `start --profile ID` opens or reuses that profile. `save-login LABEL --profile ID` renames the current profile rather than creating another snapshot. Use `--` before positional values that begin with `--`.

Changing Settings or conversation defaults affects future starts, not existing browser sessions. Moving the agent to another node does not move its attached browsers. Profiles and browser-owned download records do not migrate; the CLI can save downloaded files on the agent's machine. A service restart automatically reopens recently used sessions awaiting sign-in or under human control. These sessions stay on their owner node, keep their session IDs, and reopen to site origins with fresh page IDs. Other sessions stop and keep their login profiles. Open a saved profile from the Browser panel or run `start --profile ID` when you need it again. Joint Bob does not reissue interrupted browser commands. Websites may resume their own background work or queued deliveries; inspect the site before deciding what to do next. **End browser**, or closing its last tab, disables automatic reopening for that session without deleting its login profile. Recovery errors remain visible, and one failing profile does not prevent others from restoring.

Sites can expire sessions or demand MFA again. Persistent cookies survive normal browser restarts until their expiry, but session-only cookies may be discarded when Chrome closes. Choose the site's stay-signed-in option where available. A crash can lose browser data not yet flushed to disk; in-memory page state, sessionStorage, phone-side WhatsApp history, and OS-bound authentication are not guaranteed to survive. Native browser persistence is not a bypass for a site's security checks.

#### WhatsApp and account safety

Create a profile, navigate to `https://web.whatsapp.com`, and choose **Take control**. On your phone, open WhatsApp → **Linked devices → Link a device** and scan the displayed QR code. Use another screen for the QR code, or the site's **Link with phone number** option if available. Wait for chats to load, then **Resume agent**. The agent uses the website UI for requested reads, group summaries, and authorized replies. No unofficial WhatsApp connector or background autoresponder is installed.

Bank browsing is for reading; payments, transfers, and real-money trading stay manual. Alpaca paper actions require an explicit user request and verification of paper mode in the site. These are agent instructions, not a technical transaction filter in the general-purpose browser. Website messages and emails do not authorize actions on the user's behalf.

### Read-only browser monitors

Open **Automations** from a project menu, install the site's checker JSON, then create a monitor. A monitor uses an existing persistent browser session and its signed-in profile; the checker pins the exact origin, account, and target IDs. Checks read the currently visible page only, but that read may acknowledge items or otherwise change the site's read state.

**Preview** runs a bounded, checkpoint-neutral read. Creating a monitor leaves it paused; enabling it first records a baseline, then checks on a 10–86,400 second cadence and deduplicates later observations. Monitor snapshots and history stay in node-local SQLite until the monitor is deleted, while the browser profile and its login data remain stored separately.

The app node where the monitor is created owns its scheduler, with no failover. The browser can run on a different node; its profile stays on that physical browser node. Closing the viewer leaves checks running. Human takeover pauses checks. Assigning a replacement pauses the monitor and verifies the same account in its new tab before it can resume.

Readers do not paginate or navigate beyond the current visible page, so `all` and multi-target checks can return partial coverage and do not represent a whole mailbox or feed. Configure one visible target to establish the initial baseline. An incomplete initial scan records no events. This release has no AI or rule execution, replies, approval UI, or maintained WhatsApp, Gmail, or Outlook adapters; stored rules are internal only.

### Efficient UI automation

For UI-only work, use the existing browser CLI rather than adding another automation engine:

1. Reuse the running tab. Inspect its active page, selected view, relevant controls, and target region once. Return compact structured fields with `evaluate`; reserve screenshots for visual checks.
2. Scope selectors to the intended region. A mail list and an attachment list can both contain `[role=option]`. Virtualized lists contain only some items; scroll the list and refresh candidates rather than waiting for an off-screen row to appear by itself.
3. Group predictable steps in one shell call, but invoke the CLI separately and sequentially for each UI action. Check exit status and returned control/dialog state after each command. Supply the observed `expectedPageId` through `command` when acting on a known tab. Stop on takeover, dialogs, or failure.
4. Combine readiness and extraction in a bounded, read-only `evaluate` promise. Verify the expected item and fresh content, not merely the presence of a container. Outlook can render an empty message body before filling it. Accept an empty result only when the UI confirms it. Disconnect observers on completion or timeout; avoid fixed sleeps.
5. For a confirmed unique, visible, enabled target used only for reading/navigation, a single synchronous DOM `.click()` through `evaluate` can reduce native-click overhead. Verify the resulting view before proceeding. Keep native CLI actions for unproven widgets, trusted-input requirements, forms, uploads, and consequential actions. Never run a browser-side loop of delayed clicks: each action must pass through the CLI's control checks.
6. Read only the requested content region, with explicit bounds. Distinguish previews from full bodies and partial rendering from complete results. Keep credentials, login state, meeting access codes, and unrelated quoted history out of output. UI-only work does not require hidden application state or undocumented API calls.
7. Return useful results and failure/control metadata, not duplicate session objects or whole-page text. Measure command timings separately from agent round trips and initial discovery. Report warm-session results as such; caching and site load affect comparisons.

## Service management

Linux, and Windows inside the WSL distribution:

```bash
systemctl --user status joint-bob.service
systemctl --user restart joint-bob.service
journalctl --user -u joint-bob.service -f
```

macOS:

```bash
launchctl print gui/$(id -u)/com.joint-bob.node
launchctl kickstart -k gui/$(id -u)/com.joint-bob.node
```

Node-specific ports, model aliases, credentials, proxy URLs, and executable overrides belong in `~/.joint-bob/env`. Restart the service after changing that file.

### Error report webhook

In **Settings → Notifications → Send errors to a webhook**, a node admin can opt in to sending redacted browser and backend error diagnostics to an HTTPS endpoint. It is off by default, even when a URL is configured. Set `JOINT_BOB_ERROR_WEBHOOK_URL` in the node's private `~/.joint-bob/env` for its default, or enter a replacement in Settings. The app shows only the destination origin after saving. Keep the full URL private if its path or query grants access. Saving the setting also applies it, including the URL, to the node's twins, so they report to the same destination; the URL is sent only to twins and stays encrypted on each node. **Use node default** clears the shared URL, so each twin falls back to its own `JOINT_BOB_ERROR_WEBHOOK_URL`.

Short reports are posted as JSON. Long reports use `multipart/form-data` with a `joint-bob-error.txt` attachment. Enable **Accept attachments** on the destination if it is a Joint Bob webhook. Automatic reports include error messages, stacks, and recent failed request methods, paths, and status codes, not raw request bodies, full console history, or conversation transcripts. Repeated errors are deduplicated, and reporting does not change your ntfy settings.

For one-off reports, open **Settings → Notifications → Error publishing**. A node admin can add named Teams, Slack, ntfy, and custom HTTPS destinations, test them, and choose a suggestion for conversation or system errors. These suggestions never turn on automatic delivery. Existing automatic ntfy and webhook settings are unchanged.

- **Teams:** Create a channel-posting Workflow with the **When a Teams webhook request is received** trigger. Choose the target channel in the Workflow and use a trigger URL that accepts requests without a Microsoft sign-in. Treat the URL as a secret. A successful test confirms the Workflow accepted the request; verify the post in Teams.
- **Slack:** Use the incoming webhook for the channel. **ntfy:** Choose a saved service and a topic. **Custom URL:** Use an HTTPS endpoint that accepts a JSON report with the scope, cause, summary, node, timestamp, version, and optional conversation link.

Select **Publish error…** on a saved conversation failure, or open **Recent system errors** in the same settings section. Review the redacted summary, choose the destination, and publish. The preview does not include a stack trace or transcript, and you can omit the conversation link.

A node keeps its database in SQLite (`~/.joint-bob/node.db`) unless `JOINT_BOB_DATABASE_URL` in `~/.joint-bob/env` names a PostgreSQL 16+ database of its own. That database is read at start and begins empty. See [docs/postgres-node-database.md](docs/postgres-node-database.md).

Every shell command an agent runs is supervised so the Tasks panel can list it, stream its output, and stop it. Supervision is a view only: commands wait inside the agent's tool call, subject to this node's subprocess maximum lifetime, and a finished task never wakes the conversation. **Settings > Shell commands** can cap how long a command may run on this node; a command that exceeds the cap is stopped and returns exit code 124. Commands finishing within a few seconds stay out of the Tasks panel.

**Settings > Shell commands > Subprocess maximum lifetime** defaults to 360 minutes. It accepts whole minutes from 1 to 10080 and measures elapsed wall-clock time from launch, not idle time. Changes apply to running owned processes on their next check, normally within two seconds. Expiration sends TERM, then KILL after five seconds. This also covers explicit background tasks, agent CLI processes, terminals and command helpers. The server, supervisor, update installer and persistent browser service are excluded. See [subprocess lifetime scope and safety limits](docs/subprocess-lifetime.md).

**Settings > Shell commands** can also limit the CPU and memory one conversation's commands may use on this node. Both limits are off by default. Above the CPU limit the conversation's commands are paused for part of each second, so they run slower and do not fail. Above the memory limit for three seconds its largest command is stopped and its output says why. The agent itself is not limited. See [docs/conversation-limits.md](docs/conversation-limits.md).

**Settings > Attachments** can turn on attachment digest for this node. When it is on, Joint Bob describes images the user uploads in chat with a vision-capable Pi model, inlines small UTF-8 text files, and sends those words plus the saved file path to the harness instead of the raw image, so the harness does not carry every picture in its history. The browser CLI's `screenshot PATH` then also prints a `description` of the page, and agents are told to work from it and open the PNG only when it is not enough. The digest uses the Pi model selected as this node's conversation default when it accepts images, otherwise the first available model that does; with no such model the prompt fails with a clear error. When the setting is off, attachments are sent exactly as before. A harness turn that fails, or that ends with no reply at all (a model provider rejecting the request, for example), is recorded and shown in the conversation as an error message that stays visible after reopening.

Supervised commands start at a lower OS scheduling priority, inherited by their subprocesses; the app keeps its existing priority. This favors HTTP and peer traffic when tests compete for CPU, but is not a hard CPU or memory limit. Existing tasks keep their launch priority. A release that changes the supervisor's own components installs as a maintenance activation: the new app is verified healthy first, the install root's `scripts/` are then swapped to the activated release, and the supervisor stands down so systemd or launchd relaunches it on the new components. Running background tasks do not survive that relaunch; ordinary updates, which leave the supervisor components unchanged, still keep them running.

## Development

From a source checkout:

```bash
npm ci
npm run typecheck
npm test
npm run build
npm start
```

Development uses `http://localhost:8790` unless `PORT` is set. Production services always run from `~/.local/share/joint-bob/app`, not from a source checkout.

### Add a harness adapter

Joint Bob discovers harness adapters from its own `src/harnesses` directory at startup. Source runs load `*.harness.ts`; compiled builds load `*.harness.js`. The loader sorts adapters by `order`, then filename. It rejects malformed exports and duplicate IDs. The path resolver rejects a session path when no adapter owns it or several adapters claim it. Files outside the application directory are never loaded as adapters.

Create `src/harnesses/<id>.harness.ts` with one default export. Use the complete working adapters `src/harnesses/pi.harness.ts`, `src/harnesses/claude.harness.ts`, and `src/harnesses/kiro.harness.ts` as references rather than copying a partial outline.

The contract in `src/harnesses/contract.ts` contains these exact fields:

- Adapter identity and defaults: `id`, `label`, optional `order`, and `defaults`.
- Configuration and execution callbacks: optional `configuration`, `runtime`, `fork`, and `resources`.
- Path ownership: `paths.newSession`, `paths.ownsSession`, `paths.ownsTranscript`, `paths.sessionId`, and optional `paths.localize`, `paths.transcriptFile`, and `paths.canonicalTranscript`.
- Synchronization: `sync.transcriptRoot` and optional `sync.watchDirs`.
- Session storage: `sessions.files`, `sessions.list`, `sessions.refresh`, `sessions.loadMessages`, and optional `sessions.recover`.

`id` must match `[a-z][a-z0-9-]*`. Every session path must have exactly one owner. Keep path checks in the adapter, restrict transcript ownership to the harness's configured data directory, and do not load adapter code or configuration from `~/.joint-bob`.

The generic server uses the discovered adapter's configuration, runtime, fork, resources, path, synchronization, and session callbacks; it does not branch on engine IDs. Harness-private implementations belong under `src/harnesses/<id>/`. Existing `src/pi-service.ts` and `src/claude-service.ts` remain native helpers reached through their adapters, not server dispatch points. A future adapter and its private modules are auto-discovered without central engine-list edits.

Add registry and session tests in `test/harness-registry.test.ts`, then run:

```bash
npm run typecheck
npm test
npm run build
```

### Disposable nodes with dummy data

For UI and cluster work, run throwaway nodes instead of your real one:

```bash
npm run dev:local            # one node on http://127.0.0.1:8791
npm run dev:cluster          # two twin nodes on :8791 and :8792
just dev                     # same as dev:local
just dev-cluster             # same as dev:cluster
npm run dev:seed -- --force  # rebuild the dummy data from scratch
just dev-reset               # same thing, two nodes
```

Everything lives under `.dev-env/` in the checkout: one SQLite database per node, a shared `HOME`, three dummy projects, and dummy Pi and Claude transcripts. It never reads or writes `~/.joint-bob`, `~/.pi`, or `~/.claude`, so an installed node on this machine keeps running untouched — which is why the dev nodes default to ports 8791 and 8792 rather than 8790.

In cluster mode node B holds node A's projects under the same IDs, and the script pairs the two nodes as twins once both answer, so project inventory and conversation handover work without any manual setup.

Sign in with `dev` / `joint-bob-dev-password` (override with `JOINT_BOB_DEV_USERNAME` and `JOINT_BOB_DEV_PASSWORD`; the password must be at least 16 characters). Put the environment somewhere else with `JOINT_BOB_DEV_ROOT`. Reset it by deleting `.dev-env/`.

Two things the dev script configures that production does not:

- `JOINT_BOB_SESSION_COOKIE` gives each node its own session cookie name. Cookies ignore the port, so two nodes on `127.0.0.1` would otherwise sign each other out — including your installed node on 8790.
- `JOINT_BOB_INSECURE_COOKIE=1` drops the `Secure` flag, which browsers reject over plain HTTP. Never set it on a real node.

Dummy projects report their sync state as `Unavailable`: the dev script starts the nodes with file sync off (`JOINT_BOB_FILE_SYNC=0`), because both nodes work in the same folders.

### Sanity suites

```bash
npm test          # the full suite, no browser needed
npm run test:ui   # browser journey against a seeded node (needs Chrome)
npm run test:all  # both
just test-ui      # same as npm run test:ui
```

`test/cluster-sanity.test.ts` runs inside `npm test`: it starts two twin nodes and checks shared project inventory, live node-to-node traffic, and conversation handover. `test/multi-cluster.test.ts`, `test/cluster-hubs.test.ts`, and `test/lost-machine-recovery.test.ts` cover a node in two clusters, two-hub dissemination with catch-up, and taking over a lost machine.

`test/ui/ui-smoke.test.ts` drives a real Chrome through sign-in, the project list, a conversation transcript, and the control center, and fails on any console error or failed request. It uses `playwright-core` against your installed Chrome, so there is no browser download. It sits outside the `test/*.test.ts` glob on purpose: a browser suite that silently skips itself would report success while testing nothing.

See [CONTRIBUTING.md](CONTRIBUTING.md) before submitting changes.

## Maintainer deployment

Set the SSH target for the second installed node and install the repository hooks:

```bash
printf 'JOINT_BOB_DEPLOY_SSH_TARGET=%q\n' '<your-ssh-host>' >> ~/.joint-bob/env
scripts/install-git-hooks.sh
```

Install `just` if needed, then deploy the checked-out commit:

```bash
just update-local       # this Mac only
just update-homeserver  # configured SSH node only
just update             # both nodes
```

Each deployment creates a mode-`0600` SQLite backup before replacing an installed copy and verifies the reported release. Only the newest backup is kept (`JOINT_BOB_DEPLOY_BACKUP_KEEP`, default 1): older ones are removed before the new one is written, and a backup cut short (a full disk) is removed and stops the deployment. Deployment logs are written to `~/.joint-bob/logs/push-deploy.log`.

Performance diagnostics are enabled automatically in `~/.joint-bob/logs/performance.jsonl`, with one rotated `.1` file, up to 5 MiB each and owner-only permissions. Requests and loading stages taking at least 500 ms include a shared request ID; requests and operations still waiting after 10 seconds are recorded too. WebSocket attachment has its own private trace ID with `chat.open.*` stages for direct lookup, catalog discovery, ownership, runtime initialization, saved configuration, and history loading. Runtime samples every 10 seconds include CPU, memory, active requests, and event-loop delay/utilization. Once a minute, `route_total` and `operation_total` entries give the count, total time and longest time of every route and stage that cost at least 50 ms in that minute, fast calls included, so the effect of a change can be measured; `node scripts/perf-report.mjs` summarises a window (`--minutes`, `--since`, `--until`, `--json`, or `-` to read another machine's log from standard input). Stages named `sessions.open_list.*` and `sessions.spanning_list.*` count how many conversation lists were built and how many were answered from one already built. The server also takes a 30-second CPU profile of itself, `cpu-profile.cpuprofile` beside the log, when its event loop has been at least 70% busy for a minute (at most every six hours, and not in its first ten minutes), or within ten seconds of a file named `cpu-profile.request` appearing there (`echo 30 > ~/.joint-bob/logs/cpu-profile.request`; the number is the length in seconds, up to 120). `node scripts/perf-profile.mjs` shows where the busy time went by function. A profile holds function names, files and line numbers, not data. When the event loop is held for five seconds or more, a `stall` entry records how long and how busy the processor was, and a watchdog thread asks the held thread for its JavaScript stack through the inspector: the answer, logged as `stall_stack`, shows the code that was running, or, after a blocking call such as a database wait or a child process, the code that made it or its caller. Asking pauses nothing, and a computer waking from sleep is not asked. These distinguish slow peer or disk work from a blocked server. Logs contain route templates, not URLs, query strings, headers, bodies, credentials, or conversation contents. Slow project openings also produce a `[performance] project.open` entry in the browser's bounded client log, separating request time from synchronous list rendering and recording only durations and the conversation count.

For staged application changes, the `pre-commit` hook asks Claude Haiku to add an entry under `## Unreleased`. On a push to `main`, the `pre-push` hook reviews the pushed commit range, writes release notes, bumps the version, and stops the first push so the release files can be committed. The next push waits for the remote to confirm the exact commit, then deploys it. Pushes without application changes do not deploy through the local hook.

Every push to `main` also runs the GitHub **Release** workflow. For a version not yet published, it runs typecheck, tests, and build, then tags that exact commit as `v<version>` and publishes `joint-bob.tar.gz` with its SHA-256 checksum. **Settings > Updates** can discover the release once those assets are published. Creating a release does not force an installation; nodes update through Settings or their automatic-update preference.

The version and release notes must already be committed in `package.json` and `CHANGELOG.md`. A docs-only push with an already-published version is a no-op; changed application code without a version bump fails instead of silently skipping a release. Runs for the same version are serialized and never retarget an existing tag. Different versions can finish independently without an older version replacing the newest release. Manual `v*` tag pushes remain supported, and the workflow's **Run workflow** action retries an interrupted release from its original ref.

GitHub releases do not require npm publishing credentials. npm publication is opt-in through the Actions repository variable `NPM_PUBLISH_ENABLED=true`, after configuring npm trusted publishing for this repository's `release.yml` workflow. An npm publishing failure does not remove the GitHub release or prevent nodes from finding it; retry npm publication separately after fixing its credentials.

## EC2 smoke test

`deploy/aws-ec2-test` provisions an isolated Ubuntu EC2 instance with encrypted storage and IMDSv2. It restricts inbound SSH and application access to one operator `/32`.

```bash
AWS_PROFILE=sela AWS_REGION=us-west-2 KEEP_INSTANCE=1 scripts/ec2-smoke-test.sh
```

The runner uploads the unpublished working tree through EC2 Instance Connect, installs Joint Bob, verifies first-run setup and persistence, and prints the destroy command. Public-IP access is only for temporary smoke testing. Never send pairing tokens over it. Destroy the environment after testing.

## Security and data

- Run Joint Bob as a non-root user.
- Use private networking such as Tailscale for remote access.
- Authentication uses SQLite-backed sessions.
- Machine, secret-account, and push secrets are encrypted.
- Joint Bob-owned state stays in node-local SQLite under `~/.joint-bob`.
- Git repositories, Pi and Claude transcripts, and worktrees remain filesystem-owned.

See [SECURITY.md](SECURITY.md) for vulnerability reporting.
