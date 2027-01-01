import { api, savePreferences } from "./api.js";
import { openProjectCosts } from "./aws-costs-open.js";
import { loadProjects } from "./project-selection.js";
import { copyText } from "./relay-ui.js";
import { openSettings } from "./settings.js";
import { syncNotifyButton, toast } from "./shell.js";
import { openBobChat } from "./spotlight.js";
import { state } from "./state.js";
import { loadWorkspaces } from "./workspaces.js";
import { btn, el, field, pill, sectionCard, setStatus, statusLine } from "./onboarding-steps-core.js";

async function attachAwsToProject(projectId, credentials, label) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const [options, boardView] = await Promise.all([
    api(`/api/aws-costs?${new URLSearchParams({ command: JSON.stringify({ action: "options", projectId, timezone }) })}`),
    api(`/api/aws-costs?${new URLSearchParams({ command: JSON.stringify({ action: "board", projectId, accounts: [], period: "last-30-days", watching: false }) })}`),
  ]);
  const existing = boardView?.costs ?? null;
  const existingAccounts = existing?.settings?.accounts ?? [];
  const credKey = JSON.stringify(credentials);
  if (existingAccounts.some((item) => JSON.stringify(item.credentials) === credKey)) {
    return { alreadyAttached: true };
  }
  const account = {
    id: crypto.randomUUID(),
    name: (label || "AWS").slice(0, 120),
    ...options.account,
    credentials,
    scanSeconds: 60,
  };
  const baseSettings = existing?.settings ?? options.defaults;
  await api("/api/aws-costs", {
    method: "POST",
    body: JSON.stringify({
      action: "save",
      projectId,
      settings: { ...baseSettings, accounts: [...existingAccounts, account] },
      replaces: existing?.savedAt ?? null,
    }),
  });
  return { alreadyAttached: false };
}

export function renderClusterStep(ctx) {
  const { status } = ctx;
  const cluster = status.cluster;
  const container = el("div", { className: "ob-list" });
  if (!cluster) {
    container.append(el("p", { className: "ob-hint", text: "Cluster settings are managed by the node administrator." }));
    return container;
  }

  const nodeUrlStatus = statusLine();
  const createStatus = statusLine();
  const inviteStatus = statusLine();
  const joinStatus = statusLine();

  const nodeUrlInput = el("input", {
    testid: "onboarding-cluster-node-url",
    attrs: {
      type: "url",
      placeholder: "https://bob.tailnet.ts.net or https://bob.example.com",
      autocomplete: "off",
    },
  });
  nodeUrlInput.value = status.node.url || "";
  const saveNodeUrlBtn = btn("Save address", {
    className: "ghost compact",
    testid: "onboarding-cluster-node-url-save",
    onClick: async (_e, button) => {
      const url = nodeUrlInput.value.trim();
      button.disabled = true;
      setStatus(nodeUrlStatus, "Saving machine address…");
      try {
        await api("/api/cluster/node", {
          method: "PUT",
          body: JSON.stringify({ name: status.node.name, url }),
        });
        setStatus(nodeUrlStatus, url ? `Saved machine address (${url}).` : "Cleared machine address.", "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(nodeUrlStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  const existingClusters = cluster.clusters || [];
  let selectedClusterId = ctx.session.clusterId || existingClusters[0]?.id || "";

  const clusterSelect = el("select");
  for (const item of existingClusters) {
    clusterSelect.append(new Option(`${item.name} (${item.memberCount} node${item.memberCount === 1 ? "" : "s"})`, item.id));
  }
  if (!existingClusters.length) {
    clusterSelect.append(new Option("Create a cluster below first", ""));
  }
  clusterSelect.value = selectedClusterId && existingClusters.some((c) => c.id === selectedClusterId)
    ? selectedClusterId
    : existingClusters[0]?.id || "";
  clusterSelect.addEventListener("change", () => {
    selectedClusterId = clusterSelect.value;
    ctx.session.clusterId = selectedClusterId;
  });

  const inviteLinkInput = el("input", { attrs: { type: "text", readonly: "true", placeholder: "One-time invitation link appears here" } });
  const copyInviteBtn = btn("Copy link", {
    className: "ghost compact",
    disabled: true,
    onClick: () => copyText(inviteLinkInput.value, "Cluster invite link copied"),
  });

  const inviteBtn = btn("Generate invite link", {
    className: "ghost",
    testid: "onboarding-cluster-invite",
    disabled: !existingClusters.length,
    onClick: async (_e, button) => {
      const targetId = clusterSelect.value;
      if (!targetId) {
        setStatus(inviteStatus, "Create or select a cluster first.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(inviteStatus, "Generating one-time invitation link…");
      try {
        const { clusters } = await api("/api/clusters");
        const found = clusters.find((item) => item.id === targetId);
        if (!found) throw new Error("Selected cluster was not found.");
        const invitation = await api(`/api/clusters/${encodeURIComponent(targetId)}/invitations`, {
          method: "POST",
          body: JSON.stringify({ expectedEpoch: found.managerEpoch }),
        });
        inviteLinkInput.value = invitation.link;
        copyInviteBtn.disabled = false;
        setStatus(inviteStatus, "One-time join link ready. Share it with your teammate or second machine.", "ok");
      } catch (error) {
        setStatus(inviteStatus, error.message, "error");
      } finally {
        button.disabled = !existingClusters.length;
      }
    },
  });

  const clusterNameInput = el("input", {
    testid: "onboarding-cluster-name",
    attrs: { type: "text", maxlength: "80", placeholder: "e.g. Engineering team", autocomplete: "off" },
  });
  const createClusterBtn = btn("Create cluster", {
    className: "primary",
    testid: "onboarding-cluster-create",
    onClick: async (_e, button) => {
      const name = clusterNameInput.value.trim();
      if (!name) {
        setStatus(createStatus, "Enter a cluster name.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(createStatus, "Creating cluster…");
      try {
        const result = await api("/api/clusters", {
          method: "POST",
          body: JSON.stringify({ name }),
        });
        clusterNameInput.value = "";
        ctx.session.clusterId = result.snapshot?.body?.clusterId || "";
        setStatus(createStatus, `Cluster "${name}" created.`, "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(createStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  const joinLinkInput = el("input", {
    testid: "onboarding-cluster-join-link",
    attrs: { type: "text", placeholder: "Paste a cluster invitation link", autocomplete: "off" },
  });
  const joinClusterBtn = btn("Join cluster", {
    className: "primary",
    testid: "onboarding-cluster-join",
    onClick: async (_e, button) => {
      const link = joinLinkInput.value.trim();
      if (!link) {
        setStatus(joinStatus, "Paste an invitation link first.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(joinStatus, "Joining cluster…");
      try {
        await api("/api/clusters/join", {
          method: "POST",
          body: JSON.stringify({ link, requestId: crypto.randomUUID() }),
        });
        joinLinkInput.value = "";
        setStatus(joinStatus, "Joined cluster!", "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(joinStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  container.append(
    sectionCard("Connect machines & share with your team", {
      className: "callout",
      subtitle: "Joint Bob clusters work over VPN, Tailscale, a public HTTPS domain, or Joint Bob Relay — choose whichever connectivity fits your setup.",
      badgeNode: existingClusters.length ? pill(`${existingClusters.length} cluster${existingClusters.length === 1 ? "" : "s"}`, "ready") : pill("Optional"),
    },
      el("p", {
        className: "ob-hint",
        text: `This node: ${status.node.name}${status.node.url ? ` (${status.node.url})` : " (address not set yet)"}. Sharing a single server with teammates instead? You can also add users directly in Settings → Users.`,
      }),
      el("div", { className: "ob-form-row" }, field("This machine's HTTPS address (required before creating a cluster unless using Relay)", nodeUrlInput), saveNodeUrlBtn),
      nodeUrlStatus,
    ),
    sectionCard("Create a cluster & invite nodes", {
      subtitle: "Create a cluster to share projects, conversations, and secrets across machines.",
    },
      el("div", { className: "ob-form-row" }, field("Cluster name", clusterNameInput), createClusterBtn),
      createStatus,
      el("div", { className: "ob-form-row" }, field("Cluster to invite into", clusterSelect), inviteBtn),
      el("div", { className: "ob-form-row" }, field("One-time invite link", inviteLinkInput), copyInviteBtn),
      inviteStatus,
    ),
    sectionCard("Or join an existing cluster", {
      subtitle: "Paste a one-time invitation link generated on another Joint Bob node.",
    },
      el("div", { className: "ob-form-row" }, field("Invitation link", joinLinkInput), joinClusterBtn),
      joinStatus,
    ),
  );

  return container;
}

export function renderWorkspaceStep(ctx) {
  const { status } = ctx;
  const container = el("div", { className: "ob-list" });
  const wsStatus = statusLine();
  const projectStatus = statusLine();
  const cloudStatus = statusLine();
  const gitStatus = statusLine();

  const wsNameInput = el("input", {
    testid: "onboarding-workspace-name",
    attrs: { type: "text", maxlength: "40", placeholder: "e.g. Work, Personal, Cloud Ops", autocomplete: "off" },
  });
  const createWsBtn = btn("Create workspace", {
    className: "primary",
    testid: "onboarding-workspace-create",
    onClick: async (_e, button) => {
      const label = wsNameInput.value.trim();
      if (!label) {
        setStatus(wsStatus, "Enter a workspace name.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(wsStatus, "Creating workspace…");
      try {
        const { workspace } = await api("/api/workspaces", {
          method: "PUT",
          body: JSON.stringify({ label }),
        });
        wsNameInput.value = "";
        ctx.session.workspaceId = workspace.id;
        await loadWorkspaces().catch(() => undefined);
        setStatus(wsStatus, `Workspace "${workspace.label}" created.`, "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(wsStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  const existingWsPills = el("div", { className: "ob-chips" });
  for (const ws of status.workspaces) {
    existingWsPills.append(pill(ws.name, "accent"));
  }

  const wsSelect = el("select");
  for (const ws of status.workspaces) wsSelect.append(new Option(ws.name, ws.id));
  if (!status.workspaces.length) wsSelect.append(new Option("Create a workspace above first", ""));
  wsSelect.value = ctx.session.workspaceId && status.workspaces.some((w) => w.id === ctx.session.workspaceId)
    ? ctx.session.workspaceId
    : status.workspaces[0]?.id || "";
  wsSelect.addEventListener("change", () => { ctx.session.workspaceId = wsSelect.value; });

  const projNameInput = el("input", {
    testid: "onboarding-project-name",
    attrs: {
      type: "text",
      maxlength: "120",
      placeholder: ctx.track === "cloud-dashboards" ? "e.g. Cloud Monitoring" : "e.g. My Web App",
      autocomplete: "off",
    },
  });
  const sourcePathInput = el("input", {
    attrs: { type: "text", placeholder: "Optional: existing local folder path to import", autocomplete: "off" },
  });
  const importModeSelect = el("select");
  importModeSelect.append(
    new Option("Move into Joint Bob and leave a symlink", "move-link"),
    new Option("Move into Joint Bob", "move"),
    new Option("Copy into Joint Bob", "copy"),
  );
  const importModeField = field("Import mode", importModeSelect);
  importModeField.hidden = true;
  sourcePathInput.addEventListener("input", () => {
    importModeField.hidden = !sourcePathInput.value.trim();
  });

  const createProjBtn = btn("Create project", {
    className: "primary",
    testid: "onboarding-project-create",
    onClick: async (_e, button) => {
      const name = projNameInput.value.trim();
      const workspaceId = wsSelect.value;
      if (!workspaceId) {
        setStatus(projectStatus, "Create a workspace first.", "warn");
        return;
      }
      if (!name) {
        setStatus(projectStatus, "Enter a project name.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(projectStatus, "Creating project…");
      try {
        const sourcePath = sourcePathInput.value.trim();
        const { project } = await api("/api/projects", {
          method: "POST",
          body: JSON.stringify({
            name,
            type: workspaceId,
            synced: true,
            ...(sourcePath ? { sourcePath, importMode: importModeSelect.value } : {}),
          }),
        });
        projNameInput.value = "";
        sourcePathInput.value = "";
        importModeField.hidden = true;
        ctx.session.createdProjectId = project.id;
        await loadProjects().catch(() => undefined);
        setStatus(projectStatus, `Project "${project.name}" created.`, "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(projectStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  const existingProjectsList = el("div", { className: "ob-chips" });
  for (const project of status.projects) {
    existingProjectsList.append(pill(project.name, "ready"));
  }

  container.append(
    sectionCard("1. Workspace", {
      subtitle: "Workspaces group related projects and secrets.",
      badgeNode: status.workspaces.length ? pill(`${status.workspaces.length} workspace${status.workspaces.length === 1 ? "" : "s"}`, "ready") : pill("Needed"),
    },
      status.workspaces.length ? existingWsPills : null,
      el("div", { className: "ob-form-row" }, field("New workspace name", wsNameInput), createWsBtn),
      wsStatus,
    ),
    sectionCard("2. First project", {
      subtitle: "Create a managed project folder or import an existing local repository.",
      badgeNode: status.projects.length ? pill(`${status.projects.length} project${status.projects.length === 1 ? "" : "s"}`, "ready") : pill("Recommended", "accent"),
    },
      status.projects.length ? existingProjectsList : null,
      el("div", { className: "ob-form-grid" }, field("Workspace", wsSelect), field("Project name", projNameInput)),
      field("Existing folder path (optional)", sourcePathInput),
      importModeField,
      el("div", { className: "ob-actions-bar" }, createProjBtn),
      projectStatus,
    ),
  );

  // Cloud monitoring 1-click attach or preset
  const awsCreds = ctx.session.aws?.credentials
    || (status.aws.secrets.length ? { kind: "account", accountId: status.aws.secrets[0].id } : null)
    || (status.aws.machineCredentialsAllowed && ctx.session.awsMode === "instance-role" ? { kind: "instance-role" } : null);
  const awsLabel = ctx.session.aws?.label || status.aws.secrets[0]?.label || `Role of ${status.node.name}`;
  const targetProject = status.projects.find((p) => p.id === ctx.session.createdProjectId) || status.projects[0] || null;

  if (awsCreds || ctx.track === "cloud-dashboards") {
    const actions = [];
    if (targetProject && awsCreds) {
      actions.push(btn(`Attach AWS monitoring to "${targetProject.name}"`, {
        className: "primary compact",
        onClick: async (_e, button) => {
          button.disabled = true;
          setStatus(cloudStatus, `Attaching AWS monitoring to ${targetProject.name}…`);
          try {
            const { alreadyAttached } = await attachAwsToProject(targetProject.id, awsCreds, awsLabel);
            setStatus(
              cloudStatus,
              alreadyAttached
                ? `AWS monitoring is already attached to "${targetProject.name}" in Control panel.`
                : `AWS monitoring enabled in Control panel for "${targetProject.name}".`,
              "ok",
            );
            await ctx.refreshStatus();
          } catch (error) {
            setStatus(cloudStatus, error.message, "error");
          } finally {
            button.disabled = false;
          }
        },
      }));
    }
    if (!targetProject || ctx.track === "cloud-dashboards") {
      actions.push(btn("Create Cloud Monitoring project", {
        className: targetProject ? "ghost compact" : "primary compact",
        onClick: async (_e, button) => {
          button.disabled = true;
          setStatus(cloudStatus, "Creating Cloud Monitoring project…");
          try {
            let wsId = wsSelect.value || status.workspaces[0]?.id;
            if (!wsId) {
              const { workspace } = await api("/api/workspaces", {
                method: "PUT",
                body: JSON.stringify({ label: "Cloud" }),
              });
              wsId = workspace.id;
              await loadWorkspaces().catch(() => undefined);
            }
            const { project } = await api("/api/projects", {
              method: "POST",
              body: JSON.stringify({ name: "Cloud Monitoring", type: wsId, synced: true }),
            });
            ctx.session.createdProjectId = project.id;
            await loadProjects().catch(() => undefined);
            if (awsCreds) {
              await attachAwsToProject(project.id, awsCreds, awsLabel);
              setStatus(cloudStatus, "Created \"Cloud Monitoring\" and enabled AWS monitoring in Control panel.", "ok");
            } else {
              setStatus(cloudStatus, "Created \"Cloud Monitoring\". Connect AWS or OpenAI in Control panel anytime.", "ok");
            }
            await ctx.refreshStatus();
          } catch (error) {
            setStatus(cloudStatus, error.message, "error");
          } finally {
            button.disabled = false;
          }
        },
      }));
    }
    container.append(
      sectionCard("Control panel cloud monitoring", {
        className: "callout",
        subtitle: "Monitor AWS costs, resources, and security activity directly from this project's Control panel.",
      }, el("div", { className: "ob-actions-bar" }, ...actions), cloudStatus),
    );
  }

  // Optional Git & GitHub section
  const gitDetails = el("details", { className: "ob-details" });
  gitDetails.open = ctx.track !== "cloud-dashboards";
  const gitSummary = el("summary", { testid: "onboarding-git-toggle", text: "Optional: Connect GitHub (PAT or SSH key)" });

  const patLabelInput = el("input", { attrs: { type: "text", maxlength: "64", placeholder: "e.g. GitHub personal", autocomplete: "off" } });
  patLabelInput.value = "GitHub";
  const patTokenInput = el("input", { attrs: { type: "password", autocomplete: "new-password", placeholder: "ghp_… or github_pat_…" } });
  const savePatBtn = btn("Save GitHub token", {
    className: "ghost compact",
    onClick: async (_e, button) => {
      const label = patLabelInput.value.trim();
      const token = patTokenInput.value.trim();
      if (!label || !token) {
        setStatus(gitStatus, "Enter a label and GitHub token.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(gitStatus, "Saving GitHub token to Secrets…");
      try {
        patTokenInput.value = "";
        await api("/api/secrets/accounts", {
          method: "POST",
          body: JSON.stringify({
            label,
            provider: "github",
            variables: [
              { name: "GH_TOKEN", kind: "value", value: token },
              { name: "GITHUB_GIT_PROTOCOL", kind: "value", value: "https" },
            ],
          }),
        });
        setStatus(gitStatus, "GitHub token saved in Secrets.", "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(gitStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  let generatedSsh = null;
  const sshBox = el("div", { className: "ob-list" });
  const genSshBtn = btn("Generate SSH key", {
    className: "ghost compact",
    onClick: async (_e, button) => {
      button.disabled = true;
      setStatus(gitStatus, "Generating Ed25519 SSH key…");
      try {
        generatedSsh = await api("/api/secrets/github-ssh-key", { method: "POST" });
        sshBox.replaceChildren(
          el("p", { className: "ob-hint", text: `Add this public key to GitHub (${generatedSsh.fingerprint}), then save it to Secrets:` }),
          el("pre", { className: "ob-pre", text: generatedSsh.publicKey }),
          el("div", { className: "ob-actions-bar" },
            btn("Copy public key", {
              className: "ghost compact",
              onClick: () => copyText(generatedSsh.publicKey, "SSH public key copied"),
            }),
            btn("Save SSH key to Secrets", {
              className: "primary compact",
              onClick: async (_ev, saveBtn) => {
                if (!generatedSsh?.privateKey) return;
                saveBtn.disabled = true;
                try {
                  const privateKey = generatedSsh.privateKey;
                  generatedSsh = null;
                  await api("/api/secrets/accounts", {
                    method: "POST",
                    body: JSON.stringify({
                      label: "GitHub SSH",
                      provider: "github",
                      variables: [
                        { name: "GITHUB_SSH_KEY", kind: "file", value: privateKey },
                        { name: "GITHUB_GIT_PROTOCOL", kind: "value", value: "ssh" },
                      ],
                    }),
                  });
                  sshBox.replaceChildren();
                  setStatus(gitStatus, "GitHub SSH key saved in Secrets.", "ok");
                  await ctx.refreshStatus();
                } catch (error) {
                  setStatus(gitStatus, error.message, "error");
                  saveBtn.disabled = false;
                }
              },
            }),
          ),
        );
        setStatus(gitStatus, "SSH key generated.", "ok");
      } catch (error) {
        setStatus(gitStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  const existingGit = status.githubAccounts.length
    ? el("p", { className: "ob-hint", text: `Connected GitHub accounts: ${status.githubAccounts.map((a) => a.label).join(", ")}` })
    : null;

  gitDetails.append(
    gitSummary,
    el("div", { className: "ob-details-body" },
      existingGit,
      el("div", { className: "ob-form-grid" }, field("Account label", patLabelInput), field("Personal Access Token (HTTPS)", patTokenInput)),
      el("div", { className: "ob-actions-bar" }, savePatBtn, genSshBtn),
      sshBox,
      gitStatus,
    ),
  );
  container.append(gitDetails);

  return container;
}

export function renderAidlcStep(ctx) {
  const { status } = ctx;
  const container = el("div", { className: "ob-list" });
  const aidlcStatus = statusLine();

  const enableBtn = btn(status.aidlc.configured ? "Re-apply recommended AI-DLC defaults" : "Enable AI-DLC with recommended defaults", {
    className: "primary",
    testid: "onboarding-aidlc-enable",
    onClick: async (_e, button) => {
      button.disabled = true;
      setStatus(aidlcStatus, "Saving AI-DLC defaults…");
      try {
        const current = await api("/api/aidlc/settings");
        await api("/api/aidlc/settings", {
          method: "PUT",
          body: JSON.stringify({
            model: current.settings?.model ?? null,
            defaults: current.recommended,
          }),
        });
        setStatus(aidlcStatus, "AI-DLC defaults enabled for new projects.", "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(aidlcStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  const customizeBtn = btn("Customize in Settings → AI-DLC", {
    className: "ghost",
    onClick: () => {
      ctx.closeSilently();
      void openSettings("aidlc");
    },
  });

  container.append(
    sectionCard("AI-Driven Development Lifecycle (AI-DLC)", {
      subtitle: "Standardizes inception, planning, construction, review sign-offs, and safe auto-merge guardrails across projects.",
      badgeNode: status.aidlc.configured ? pill("Configured", "ready") : pill("Optional"),
    },
      el("p", {
        className: "ob-hint",
        text: "Recommended defaults include Architect, Builder, and Reviewer roles, human sign-off for user-facing and security changes, and automatic framework updates.",
      }),
      el("div", { className: "ob-actions-bar" }, enableBtn, customizeBtn),
      aidlcStatus,
    ),
  );

  return container;
}

function isValidBobMasterLayaEndpoint(rawUrl) {
  if (!rawUrl || !rawUrl.trim()) return false;
  try {
    const url = new URL(rawUrl.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    if (url.username || url.password || url.hash || url.search) return false;
    if (url.protocol === "http:" && !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

function resolveBobMasterDecision(status) {
  const dm = status.decisionModel;
  if (dm?.model === "laya") {
    if (isValidBobMasterLayaEndpoint(dm.layaUrl)) {
      return { ready: true, config: { provider: "laya", endpoint: dm.layaUrl.trim() }, reason: "" };
    }
    return {
      ready: false,
      config: null,
      reason: "Bob Master needs an HTTPS or loopback HTTP Laya server URL (local Laya without a server URL cannot be used directly). Add a valid Laya URL in Step 2 or choose TypeSafe Jev / OpenAI Decisions.",
    };
  }
  if (dm?.model === "openai-decisions") {
    if (dm.ready || (dm.secrets?.openai?.length ?? 0) > 0) {
      return { ready: true, config: { provider: "openai-decisions" }, reason: "" };
    }
    return { ready: false, config: null, reason: "Save an OpenAI API key in Step 2 to use OpenAI Decisions with Bob Master." };
  }
  if (dm?.model === "typesafe") {
    if (dm.ready || (dm.secrets?.typesafe?.length ?? 0) > 0) {
      return { ready: true, config: { provider: "jev" }, reason: "" };
    }
    return { ready: false, config: null, reason: "Save a TypeSafe Jev API key in Step 2 (or switch to OpenAI Decisions) before enabling Bob Master." };
  }
  if ((dm?.secrets?.typesafe?.length ?? 0) > 0) return { ready: true, config: { provider: "jev" }, reason: "" };
  if ((dm?.secrets?.openai?.length ?? 0) > 0) return { ready: true, config: { provider: "openai-decisions" }, reason: "" };
  if (isValidBobMasterLayaEndpoint(dm?.layaUrl)) return { ready: true, config: { provider: "laya", endpoint: dm.layaUrl.trim() }, reason: "" };
  return { ready: false, config: null, reason: "Configure a Decision model in Step 2 before enabling Bob Master." };
}

export function renderBobMasterStep(ctx) {
  const { status } = ctx;
  const master = status.bobMaster;
  const container = el("div", { className: "ob-list" });
  if (!master) {
    container.append(el("p", { className: "ob-hint", text: "Bob Master settings are managed by the node administrator." }));
    return container;
  }

  if (!master.supported) {
    container.append(
      sectionCard("Bob Master (macOS companion)", {
        className: "subtle",
        subtitle: "Global hotkey voice control and desktop automation for macOS.",
        badgeNode: pill("macOS only"),
      },
        el("p", {
          className: "ob-hint",
          testid: "onboarding-bob-master-requirement-notice",
          text: "Bob Master runs on macOS. This node is not running macOS — when you pair a Mac node, you can enable Bob Master there (requires both a Decision model and a Realtime model: OpenAI Realtime or Google Realtime / Gemini Live).",
        }),
      ),
    );
    return container;
  }

  const decisionState = resolveBobMasterDecision(status);
  const decisionReady = decisionState.ready;
  const saveStatus = statusLine();
  const secretStatus = statusLine();

  let realtimeProvider = ctx.session.bobMasterProvider
    || (master.realtimeAccounts.length ? "openai-realtime" : master.googleRealtimeAccounts.length ? "google-realtime" : "openai-realtime");

  const providerSelect = el("select", { testid: "onboarding-bob-master-realtime-provider" });
  providerSelect.append(
    new Option("OpenAI Realtime (gpt-realtime-2.1)", "openai-realtime"),
    new Option("Google Realtime / Gemini Live (gemini-4-live)", "google-realtime"),
  );
  providerSelect.value = realtimeProvider;

  const secretSelect = el("select");
  const keyInput = el("input", { attrs: { type: "password", autocomplete: "new-password" } });

  const enableBtn = btn(master.configured ? "Update Bob Master configuration" : "Enable Bob Master", {
    className: "primary",
    testid: "onboarding-bob-master-enable",
    onClick: async (_e, button) => {
      const secretAccountId = secretSelect.value;
      if (!decisionReady || !decisionState.config) {
        setStatus(saveStatus, decisionState.reason || "Configure a Decision model in Step 2 first.", "warn");
        return;
      }
      if (!secretAccountId) {
        setStatus(saveStatus, "Save or choose a Realtime API key secret first.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(saveStatus, "Saving Bob Master settings…");
      try {
        const { settings: current } = await api("/api/bob-master/settings");
        const plannerModel = realtimeProvider === "google-realtime" ? "gemini-4-live" : "gpt-realtime-2.1";
        await api("/api/bob-master/settings", {
          method: "PUT",
          body: JSON.stringify({
            ...current,
            planner: {
              provider: realtimeProvider,
              model: plannerModel,
              secretAccountId,
            },
            decision: decisionState.config,
          }),
        });
        setStatus(saveStatus, "Bob Master configured! Launch it anytime from Settings → Bob Master.", "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(saveStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  function syncRealtimeControls() {
    const isGoogle = realtimeProvider === "google-realtime";
    const accounts = isGoogle ? master.googleRealtimeAccounts : master.realtimeAccounts;
    secretSelect.replaceChildren();
    if (!accounts.length) {
      secretSelect.append(new Option(isGoogle ? "No Google AI Studio secret saved yet" : "No OpenAI Realtime secret saved yet", ""));
    } else {
      for (const account of accounts) secretSelect.append(new Option(account.label, account.id));
    }
    if (ctx.session.bobMasterSecretId && accounts.some((a) => a.id === ctx.session.bobMasterSecretId)) {
      secretSelect.value = ctx.session.bobMasterSecretId;
    }
    keyInput.placeholder = isGoogle ? "Paste GEMINI_API_KEY (Google AI Studio)" : "Paste OPENAI_REALTIME_API_KEY (OpenAI API)";
    enableBtn.disabled = !decisionReady || !secretSelect.value;
  }

  providerSelect.addEventListener("change", () => {
    realtimeProvider = providerSelect.value;
    ctx.session.bobMasterProvider = realtimeProvider;
    syncRealtimeControls();
  });
  secretSelect.addEventListener("change", () => {
    ctx.session.bobMasterSecretId = secretSelect.value;
    enableBtn.disabled = !decisionReady || !secretSelect.value;
  });
  syncRealtimeControls();

  const saveKeyBtn = btn("Save Realtime key to Secrets", {
    className: "ghost compact",
    onClick: async (_e, button) => {
      const value = keyInput.value.trim();
      if (!value) {
        setStatus(secretStatus, "Paste an API key first.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(secretStatus, "Saving key to Secrets…");
      try {
        keyInput.value = "";
        const isGoogle = realtimeProvider === "google-realtime";
        const created = await api("/api/secrets/accounts", {
          method: "POST",
          body: JSON.stringify({
            label: isGoogle ? "Google AI Studio (Realtime)" : "OpenAI Realtime",
            provider: isGoogle ? "google-ai" : "openai-realtime",
            variables: [{ name: isGoogle ? "GEMINI_API_KEY" : "OPENAI_REALTIME_API_KEY", kind: "value", value }],
          }),
        });
        ctx.session.bobMasterSecretId = created.account.id;
        setStatus(secretStatus, `Saved "${created.account.label}" in Secrets.`, "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(secretStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  const reqBox = el(
    "div",
    { className: `ob-card ${decisionReady && master.realtimeReady ? "callout" : "warn"}`, testid: "onboarding-bob-master-requirement-notice" },
    el("strong", { text: "Bob Master requires BOTH models before enabling:" }),
    el("div", { className: "ob-row" },
      el("span", { text: "1. Decision model (TypeSafe Jev, OpenAI Decisions, or Laya via HTTPS/loopback URL)" }),
      decisionReady
        ? pill("Ready", "ready")
        : btn("Configure in Step 2", { className: "ghost compact", onClick: () => ctx.goToStep("decision") }),
    ),
    !decisionReady && decisionState.reason
      ? el("p", { className: "ob-hint", text: decisionState.reason })
      : null,
    el("div", { className: "ob-row" },
      el("span", { text: "2. Realtime model (OpenAI Realtime or Google Realtime / Gemini Live)" }),
      master.realtimeReady ? pill("Ready", "ready") : pill("API key needed", "warn"),
    ),
  );

  container.append(
    sectionCard("Bob Master · macOS Voice & Desktop Companion", {
      subtitle: "Control apps, browse, and talk to Bob from anywhere on your Mac with a global shortcut.",
      badgeNode: master.configured ? pill("Configured", "ready") : pill("Optional"),
    }, reqBox),
    sectionCard("Realtime model & secret", {
      subtitle: "Choose OpenAI Realtime or Google Realtime (Gemini Live). API usage is billed separately from subscriptions.",
    },
      field("Realtime provider", providerSelect),
      field("Saved Realtime secret", secretSelect),
      el("div", { className: "ob-form-row" }, field("Or save a new API key to Secrets", keyInput), saveKeyBtn),
      secretStatus,
      el("p", {
        className: "ob-hint",
        text: "macOS permissions note: Bob Master asks for Accessibility and Screen Recording permissions (allow them via Bob → Permissions in the Mac menu bar).",
      }),
      el("div", { className: "ob-actions-bar" }, enableBtn),
      saveStatus,
    ),
  );

  return container;
}

const STARTER_PROMPTS = {
  "solo-dev": [
    "Summarize my project structure and suggest a high-impact next task",
    "Explain how Git worktrees and AI-DLC work in Joint Bob",
    "Check my active projects and tell me what needs attention",
  ],
  "team-dev": [
    "How do I share a project and connection pool across our cluster?",
    "Summarize what conversations are running across our workspace",
    "Help me set up AI-DLC review rules for our team",
  ],
  "cloud-dashboards": [
    "Show my AWS costs and running resources in Control panel",
    "Help me set up a daily cloud spend anomaly alert",
    "Build a dashboard summarizing my cloud spend and active alerts",
  ],
};

export function renderReadyStep(ctx) {
  const { status } = ctx;
  const container = el("div", { className: "ob-list" });
  const notifyStatus = statusLine();

  const notifyCheckbox = el("input", { attrs: { type: "checkbox" } });
  notifyCheckbox.checked = Boolean(state.notificationsEnabled);
  notifyCheckbox.addEventListener("change", async () => {
    try {
      state.notificationsEnabled = notifyCheckbox.checked;
      await savePreferences({ notificationsEnabled: notifyCheckbox.checked });
      syncNotifyButton();
      setStatus(notifyStatus, notifyCheckbox.checked ? "Browser notifications enabled." : "Browser notifications muted.", "ok");
    } catch (error) {
      setStatus(notifyStatus, error.message, "error");
    }
  });

  const ntfyNote = status.notifications.ntfyCount > 0
    ? `${status.notifications.ntfyCount} ntfy push server${status.notifications.ntfyCount === 1 ? "" : "s"} configured.`
    : "Need mobile push notifications? Add an ntfy server anytime in Settings → Notifications.";

  const bobAvatar = el("span", { className: "ob-bob-avatar", attrs: { "aria-hidden": "true" } });
  const hat = document.createElement("img");
  hat.src = "/icon-mark.svg";
  hat.alt = "";
  hat.width = 26;
  hat.height = 26;
  bobAvatar.append(hat);

  const meetBobCard = sectionCard("Meet Bob — your guide & assistant", { className: "callout" },
    el("div", { className: "ob-bob-callout" },
      bobAvatar,
      el("div", { className: "ob-list" },
        el("p", {
          className: "ob-hint",
          text: "Bob watches your running agents across every project, helps run tasks, and can answer any question about Joint Bob itself.",
        }),
        el("p", {
          className: "ob-hint",
          text: "You can reopen this Setup guide anytime from Bob's floating icon in the corner — click Bob's icon and choose Setup guide (or open it from Settings or Command+K).",
        }),
      ),
    ),
  );

  const promptInput = el("textarea", {
    testid: "onboarding-first-prompt",
    attrs: {
      rows: "3",
      placeholder: "Ask Bob a question about Joint Bob, your project, or your cloud setup…",
    },
  });

  const starters = STARTER_PROMPTS[ctx.track] || STARTER_PROMPTS["solo-dev"];
  const chips = el("div", { className: "ob-chips" });
  for (const starter of starters) {
    const chip = el("button", {
      className: "ob-chip",
      text: starter,
      attrs: { type: "button" },
    });
    chip.addEventListener("click", () => {
      promptInput.value = starter;
      promptInput.focus();
    });
    chips.append(chip);
  }

  const startChatBtn = btn("Ask Bob", {
    className: "primary",
    testid: "onboarding-start-chat",
    onClick: async () => {
      const text = promptInput.value.trim() || starters[0];
      await ctx.completeOnboarding({ highlight: false });
      openBobChat(text);
    },
  });

  const openControlPanelBtn = btn("Open Control panel", {
    className: ctx.track === "cloud-dashboards" ? "primary" : "ghost",
    testid: "onboarding-open-control-panel",
    onClick: async () => {
      await ctx.completeOnboarding({ highlight: false });
      const targetId = ctx.session.createdProjectId || status.projects[0]?.id || state.activeProjectId || state.projects[0]?.id;
      if (targetId) {
        void openProjectCosts(targetId);
      } else {
        toast("Create a project first to open its Control panel.");
      }
    },
  });

  const finishBtn = btn("Finish setup", {
    className: "ghost",
    testid: "onboarding-finish",
    onClick: async () => {
      await ctx.completeOnboarding({ highlight: true });
    },
  });

  container.append(
    sectionCard("Notifications", {
      subtitle: ntfyNote,
    },
      el("label", { className: "ob-checkbox" }, notifyCheckbox, el("span", { text: "Notify me in this browser when an agent stops or needs input" })),
      notifyStatus,
    ),
    meetBobCard,
    sectionCard("Ask your first question", {
      subtitle: "Pick a starter or type anything below — or click Finish setup to start exploring.",
    },
      chips,
      field("Your first message to Bob", promptInput),
      el("div", { className: "ob-actions-bar" }, startChatBtn, openControlPanelBtn, finishBtn),
    ),
  );

  return container;
}
