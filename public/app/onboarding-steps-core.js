import { api } from "./api.js";
import { copyText } from "./relay-ui.js";
import { openSettings } from "./settings.js";

export function el(tag, { className, text, testid, attrs } = {}, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (testid) node.dataset.testid = testid;
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value !== undefined && value !== null) node.setAttribute(key, String(value));
    }
  }
  for (const child of children.flat()) {
    if (child !== null && child !== undefined && child !== false) {
      node.append(typeof child === "string" ? document.createTextNode(child) : child);
    }
  }
  return node;
}

export function btn(label, { className = "ghost", testid, onClick, disabled = false, type = "button", title } = {}) {
  const node = el("button", { className, text: label, testid, attrs: { type, ...(title ? { title } : {}) } });
  node.disabled = Boolean(disabled);
  if (onClick) {
    node.addEventListener("click", (event) => {
      void Promise.resolve(onClick(event, node));
    });
  }
  return node;
}

export function pill(label, kind = "") {
  return el("span", { className: `ob-pill ${kind}`.trim(), text: label });
}

export function statusLine(testid) {
  return el("p", { className: "ob-status", testid, attrs: { role: "status", "aria-live": "polite" } });
}

export function setStatus(node, message, kind = "") {
  node.textContent = message || "";
  if (kind) node.dataset.kind = kind;
  else delete node.dataset.kind;
}

export function field(labelText, control) {
  const wrapper = el("label", { className: "ob-field" });
  wrapper.append(el("span", { text: labelText }), control);
  return wrapper;
}

export function externalLink(label, href) {
  const link = el("a", {
    className: "ob-link",
    text: label,
    attrs: { href, target: "_blank", rel: "noopener noreferrer" },
  });
  return link;
}

export function sectionCard(title, { subtitle, className = "", badgeNode } = {}, ...children) {
  const head = el("div", { className: "ob-card-head" }, el("h3", { text: title }), badgeNode || null);
  return el(
    "section",
    { className: `ob-card ${className}`.trim() },
    head,
    subtitle ? el("p", { className: "ob-hint", text: subtitle }) : null,
    ...children,
  );
}

const TRACKS = [
  {
    id: "solo-dev",
    title: "Solo developer",
    desc: "Coding agents, connection pools, Git workflows, and optional AI-DLC on your machine.",
  },
  {
    id: "team-dev",
    title: "Team / multi-machine",
    desc: "Share projects across machines via clusters, pools, and structured workflows.",
  },
  {
    id: "cloud-dashboards",
    title: "Cloud monitoring & dashboards",
    desc: "AWS & OpenAI spend monitoring in Control panel, alerts, and custom dashboards.",
  },
];

function createProfileLoginBox(harness, ctx, onDone) {
  const box = el("div", { className: "ob-inline-panel" });
  const providerId = harness.id === "pi" ? "openai-codex" : harness.id;
  const labelInput = el("input", {
    attrs: {
      type: "text",
      maxlength: "80",
      autocomplete: "off",
      placeholder: `e.g. Personal ${harness.label}`,
    },
  });
  labelInput.value = `My ${harness.label}`;

  let kiroMethod = null;
  let kiroStartUrl = null;
  let kiroRegion = null;
  const extraFields = [];
  if (harness.id === "kiro") {
    kiroMethod = el("select");
    kiroMethod.append(new Option("AWS IAM Identity Center", "identity-center"), new Option("API key", "api-key"));
    kiroStartUrl = el("input", { attrs: { type: "url", placeholder: "https://your-org.awsapps.com/start", autocomplete: "off" } });
    kiroRegion = el("input", { attrs: { type: "text", placeholder: "us-east-1", autocomplete: "off" } });
    const urlField = field("IAM Identity Center start URL", kiroStartUrl);
    const regionField = field("AWS region", kiroRegion);
    const syncKiro = () => {
      const apiKeyMode = kiroMethod.value === "api-key";
      urlField.hidden = apiKeyMode;
      regionField.hidden = apiKeyMode;
    };
    kiroMethod.addEventListener("change", syncKiro);
    syncKiro();
    extraFields.push(field("Kiro sign-in method", kiroMethod), urlField, regionField);
  }

  const loginArea = el("div", { className: "ob-list" });
  const status = statusLine();
  let pollTimer = null;
  let activeProfileId = null;
  let lastLoginJson = "";

  const stopPolling = () => {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };
  ctx.registerCleanup(stopPolling);

  function schedulePoll(profileId, delayMs) {
    stopPolling();
    pollTimer = setTimeout(async () => {
      if (!box.isConnected) return;
      try {
        const { login } = await api(`/api/provider-profiles/${encodeURIComponent(profileId)}/login`);
        if (!box.isConnected) return;
        const active = document.activeElement;
        if (login.state === "waiting" && login.prompt && active && loginArea.contains(active) && active.tagName === "INPUT") {
          schedulePoll(profileId, 2000);
          return;
        }
        if (login.state === "waiting" && JSON.stringify(login) === lastLoginJson) {
          schedulePoll(profileId, 1500);
          return;
        }
        renderLoginState(profileId, login);
      } catch (error) {
        setStatus(status, error.message, "error");
      }
    }, delayMs);
  }

  function renderLoginState(profileId, loginState) {
    stopPolling();
    lastLoginJson = JSON.stringify(loginState ?? null);
    loginArea.replaceChildren();
    if (!loginState) return;
    if (loginState.message && !loginState.prompt) {
      loginArea.append(el("p", { className: "ob-hint", text: loginState.message }));
    }
    if (loginState.url) {
      try {
        const parsed = new URL(loginState.url);
        if (parsed.protocol === "https:") {
          loginArea.append(externalLink("Open provider sign-in page", parsed.href));
        }
      } catch { /* ignore malformed url */ }
    }
    const code = loginState.deviceCode ?? loginState.userCode;
    if (code) {
      loginArea.append(el("p", { className: "ob-hint", text: `Device code: ${code}` }));
    }
    if (loginState.prompt) {
      let answerControl;
      if (loginState.prompt.type === "select" && Array.isArray(loginState.prompt.options)) {
        answerControl = el("select");
        for (const opt of loginState.prompt.options) {
          answerControl.append(new Option(opt.label, opt.id));
        }
      } else {
        answerControl = el("input", { attrs: { type: "password", autocomplete: "off" } });
      }
      const continueBtn = btn("Continue sign-in", {
        className: "primary compact",
        onClick: async (_e, button) => {
          button.disabled = true;
          try {
            const answer = answerControl.value;
            if (answerControl.tagName === "INPUT") answerControl.value = "";
            await api(`/api/provider-profiles/${encodeURIComponent(profileId)}/login`, {
              method: "PUT",
              body: JSON.stringify({ answer }),
            });
            const { login } = await api(`/api/provider-profiles/${encodeURIComponent(profileId)}/login`);
            renderLoginState(profileId, login);
          } catch (error) {
            setStatus(status, error.message, "error");
          } finally {
            button.disabled = false;
          }
        },
      });
      loginArea.append(field(loginState.prompt.message || "Enter response", answerControl), el("div", { className: "ob-actions-bar" }, continueBtn));
    }

    if (loginState.state === "waiting") {
      const cancelBtn = btn("Cancel sign-in", {
        className: "ghost compact",
        onClick: async () => {
          stopPolling();
          try {
            await api(`/api/provider-profiles/${encodeURIComponent(profileId)}/login`, { method: "DELETE" });
            loginArea.replaceChildren();
            setStatus(status, "Sign-in cancelled.", "");
          } catch (error) {
            setStatus(status, error.message, "error");
          }
        },
      });
      loginArea.append(el("div", { className: "ob-actions-bar" }, cancelBtn));
      schedulePoll(profileId, 1500);
    } else if (loginState.state === "complete" || loginState.state === "signed_in" || loginState.state === "ready") {
      setStatus(status, `${harness.label} signed in! Refreshing readiness…`, "ok");
      void onDone();
    } else if (loginState.state === "error" || loginState.state === "failed") {
      setStatus(status, loginState.message || "Sign-in did not complete.", "error");
    }
  }

  const startBtn = btn(harness.id === "pi" ? "Connect ChatGPT via Pi" : `Add ${harness.label} profile & sign in`, {
    className: "primary compact",
    onClick: async (_e, button) => {
      const label = labelInput.value.trim();
      if (!label) {
        setStatus(status, "Enter a profile name first.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(status, "Starting sign-in…");
      try {
        let kiroPayload;
        if (harness.id === "kiro") {
          if (kiroMethod.value === "api-key") {
            kiroPayload = { apiKey: true };
          } else {
            if (!kiroStartUrl.value.trim() || !kiroRegion.value.trim()) {
              throw new Error("Enter the IAM Identity Center start URL and AWS region.");
            }
            kiroPayload = { startUrl: kiroStartUrl.value.trim(), region: kiroRegion.value.trim() };
          }
        }
        const created = await api("/api/provider-profiles", {
          method: "POST",
          body: JSON.stringify({ provider: providerId, label, ...(kiroPayload ? { kiro: kiroPayload } : {}) }),
        });
        activeProfileId = created.profile.id;
        const { login } = await api(`/api/provider-profiles/${encodeURIComponent(activeProfileId)}/login`, {
          method: "POST",
        });
        renderLoginState(activeProfileId, login);
      } catch (error) {
        setStatus(status, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  const openConnectionsBtn = btn("Open Connections settings", {
    className: "ghost compact",
    onClick: () => {
      ctx.closeSilently();
      void openSettings("connections");
    },
  });

  box.append(
    el("div", { className: "ob-form-row" }, field("Profile name", labelInput), ...extraFields),
    el("div", { className: "ob-actions-bar" }, startBtn, openConnectionsBtn),
    loginArea,
    status,
  );
  return box;
}

export function renderHarnessStep(ctx) {
  const { status } = ctx;
  const container = el("div", { className: "ob-list" });
  const trackStatus = statusLine();

  const trackGrid = el("div", { className: "ob-choice-grid" });
  for (const track of TRACKS) {
    const selected = ctx.track === track.id;
    const card = el(
      "button",
      {
        className: "ob-choice-card",
        testid: `onboarding-track-${track.id}`,
        attrs: { type: "button", "aria-pressed": String(selected) },
      },
      el("strong", { text: track.title }),
      el("span", { text: track.desc }),
    );
    card.addEventListener("click", () => {
      void ctx.selectTrack(track.id).catch((error) => setStatus(trackStatus, error.message, "error"));
    });
    trackGrid.append(card);
  }

  container.append(
    sectionCard("1. Choose how you plan to use Joint Bob", {
      subtitle: "This highlights the most relevant setup steps — you can still visit or skip any step at any time.",
    }, trackGrid, trackStatus),
  );

  const checkStatus = statusLine();
  const recheckBtn = btn("Refresh readiness", {
    className: "ghost compact",
    onClick: async (_e, button) => {
      button.disabled = true;
      setStatus(checkStatus, "Checking installed coding agents…");
      try {
        await ctx.refreshStatus({ check: true });
      } catch (error) {
        setStatus(checkStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  const harnessRows = el("div", { className: "ob-list" });
  for (const harness of status.harnesses) {
    const pillNode = harness.ready
      ? pill("Ready", "ready")
      : harness.installed
        ? pill("Installed · Sign in needed", "warn")
        : pill("Not installed");

    const row = el("div", { className: "ob-row" });
    const info = el(
      "div",
      { className: "ob-row-info" },
      el("strong", { text: harness.label }),
      el("small", {
        text: harness.ready
          ? `${harness.profilesCount} profile${harness.profilesCount === 1 ? "" : "s"} connected · Ready to run conversations`
          : harness.installed
            ? "Installed on this machine. Connect an account to start running conversations."
            : "Install the CLI on this machine, then click Refresh readiness.",
      }),
    );

    const actions = el("div", { className: "ob-row-actions" }, pillNode);
    let inlinePanel = null;
    if (harness.installed) {
      const connectBtn = btn(harness.ready ? "Add another account" : "Sign in", {
        className: harness.ready ? "ghost compact" : "primary compact",
        onClick: () => {
          if (inlinePanel) {
            inlinePanel.remove();
            inlinePanel = null;
            return;
          }
          inlinePanel = createProfileLoginBox(harness, ctx, async () => {
            await ctx.refreshStatus({ check: true });
          });
          row.append(inlinePanel);
        },
      });
      actions.append(connectBtn);
    }
    row.append(info, actions);
    harnessRows.append(row);
  }

  const readySummary = status.readyHarnessCount > 0
    ? pill(`${status.readyHarnessCount} ready`, "ready")
    : pill("None ready yet", "warn");

  const harnessChildren = [harnessRows, el("div", { className: "ob-actions-bar" }, recheckBtn), checkStatus];

  if (status.readyHarnessCount === 0) {
    const exploreNote = el(
      "div",
      { className: "ob-card warn" },
      el("p", {
        className: "ob-hint",
        text: ctx.session.exploreWithoutHarness
          ? "Exploring without a harness is enabled. You can continue setup now and connect a coding agent later from Settings → Connections."
          : "Connect at least one coding agent above to run conversations — or continue without one if you only want to explore or set up dashboards first.",
      }),
    );
    if (!ctx.session.exploreWithoutHarness) {
      exploreNote.append(
        el(
          "div",
          { className: "ob-actions-bar" },
          btn("Explore without a harness", {
            className: "ob-link-btn",
            testid: "onboarding-explore-without-harness",
            onClick: () => {
              ctx.session.exploreWithoutHarness = true;
              ctx.render();
            },
          }),
        ),
      );
    }
    harnessChildren.push(exploreNote);
  }

  container.append(
    sectionCard("2. Connect a coding agent (harness)", {
      subtitle: "Joint Bob runs your coding agents (Claude Code, Pi, OpenAI Codex, Kiro, Antigravity). At least one ready agent unlocks Quick start.",
      badgeNode: readySummary,
    }, ...harnessChildren),
  );

  return container;
}

export function renderDecisionStep(ctx) {
  const { status } = ctx;
  const dm = status.decisionModel;
  const guardian = status.guardian;
  const container = el("div", { className: "ob-list" });
  if (!dm) {
    container.append(el("p", { className: "ob-hint", text: "System AI decision model settings are managed by the node administrator." }));
    return container;
  }

  let selectedModel = ctx.session.decisionChoice || dm.model || "typesafe";
  const saveStatus = statusLine();

  const models = [
    {
      id: "typesafe",
      title: "TypeSafe Jev",
      desc: "Hosted decision model purpose-built for fast routing, Guardian checks, and Bob actions.",
      linkText: "Get a key at typesafe.ai",
      linkHref: "https://typesafe.ai",
      testid: "onboarding-decision-typesafe",
    },
    {
      id: "openai-decisions",
      title: "OpenAI Decisions (gpt-6-luna)",
      desc: "Uses OpenAI's gpt-6-luna via your OpenAI API key for routing, Guardian, and Bob.",
      linkText: "Create an OpenAI API key",
      linkHref: "https://platform.openai.com/api-keys",
      testid: "onboarding-decision-openai-decisions",
    },
    {
      id: "laya",
      title: "Laya (Open-source)",
      desc: "Free, self-hosted decision model. Runs locally on supported hardware or on a remote GPU server.",
      testid: "onboarding-decision-laya",
    },
  ];

  const choiceGrid = el("div", { className: "ob-choice-grid" });
  const detailHost = el("div", { className: "ob-list" });

  // Inputs preserved per selection
  const typesafeSelect = el("select");
  typesafeSelect.append(new Option("Automatic (use single saved key)", ""), ...dm.secrets.typesafe.map((s) => new Option(s.label, s.id)));
  typesafeSelect.value = dm.typesafeAccountId || "";
  const typesafeKeyInput = el("input", { attrs: { type: "password", autocomplete: "new-password", placeholder: "Paste TYPESAFE_AI_API_KEY to save a new secret" } });

  const openaiSelect = el("select");
  openaiSelect.append(new Option("Automatic (use single saved key)", ""), ...dm.secrets.openai.map((s) => new Option(s.label, s.id)));
  openaiSelect.value = dm.openaiAccountId || "";
  const openaiKeyInput = el("input", { attrs: { type: "password", autocomplete: "new-password", placeholder: "Paste sk-… OPENAI_API_KEY to save a new secret" } });

  const layaUrlInput = el("input", { attrs: { type: "url", autocomplete: "off", placeholder: "http://gpu-box:8000 (leave empty for local Laya)" } });
  layaUrlInput.value = dm.layaUrl || "";
  const layaKeyInput = el("input", { attrs: { type: "password", autocomplete: "new-password", placeholder: "Optional LAYA_API_KEY for remote server" } });
  const layaInstallStatus = statusLine();

  let layaPollTimer = null;
  const stopLayaPoll = () => {
    if (layaPollTimer) {
      clearTimeout(layaPollTimer);
      layaPollTimer = null;
    }
  };
  ctx.registerCleanup(stopLayaPoll);

  function renderDetails() {
    detailHost.replaceChildren();
    if (selectedModel === "typesafe") {
      detailHost.append(
        sectionCard("TypeSafe Jev credentials", {
          subtitle: "Paste a TypeSafe API key below or select an existing key from Secrets. Keys are stored encrypted in Secrets and never kept in preferences.",
        },
          el("div", { className: "ob-actions-bar" }, externalLink("Get an API key at https://typesafe.ai", "https://typesafe.ai")),
          dm.secrets.typesafe.length ? field("Saved TypeSafe secret", typesafeSelect) : null,
          field("Or add a new TypeSafe API key (TYPESAFE_AI_API_KEY)", typesafeKeyInput),
        ),
      );
    } else if (selectedModel === "openai-decisions") {
      detailHost.append(
        sectionCard("OpenAI Decisions (gpt-6-luna) credentials", {
          subtitle: "Uses your OpenAI API key (billed separately from ChatGPT subscriptions). Keys are stored encrypted in Secrets.",
        },
          el("div", { className: "ob-actions-bar" }, externalLink("Create an API key at https://platform.openai.com/api-keys", "https://platform.openai.com/api-keys")),
          dm.secrets.openai.length ? field("Saved OpenAI secret", openaiSelect) : null,
          field("Or add a new OpenAI API key (OPENAI_API_KEY)", openaiKeyInput),
        ),
      );
    } else {
      const laya = dm.laya;
      const hwText = laya.installing
        ? "Laya is currently installing on this machine…"
        : laya.installError
          ? `Install failed: ${laya.installError}`
          : laya.installed
            ? laya.running ? "Installed and running locally." : "Installed locally (starts on first use)."
            : laya.allowed
              ? "This machine meets the hardware requirements to run Laya locally."
              : laya.reason || "Local Laya is not available on this machine. You can point to a remote Laya server URL below.";
      const layaChildren = [
        el("p", { className: "ob-hint", text: hwText }),
      ];
      if (laya.allowed && !laya.installed && !laya.installing) {
        layaChildren.push(
          el("div", { className: "ob-actions-bar" }, btn("Install Laya locally", {
            className: "ghost compact",
            onClick: async (_e, button) => {
              button.disabled = true;
              setStatus(layaInstallStatus, "Starting local Laya installation…");
              try {
                let state = await api("/api/guardian/laya/install", { method: "POST" });
                const poll = async () => {
                  if (!detailHost.isConnected) return;
                  if (state.installing) {
                    setStatus(layaInstallStatus, "Installing Laya… this can take a few minutes.");
                    layaPollTimer = setTimeout(async () => {
                      try {
                        state = await api("/api/guardian/laya");
                        await poll();
                      } catch (error) {
                        setStatus(layaInstallStatus, error.message, "error");
                      }
                    }, 3000);
                  } else {
                    await ctx.refreshStatus();
                  }
                };
                await poll();
              } catch (error) {
                setStatus(layaInstallStatus, error.message, "error");
                button.disabled = false;
              }
            },
          })),
        );
      }
      layaChildren.push(
        layaInstallStatus,
        field("Remote Laya server URL (optional)", layaUrlInput),
        field("Optional remote Laya API key (LAYA_API_KEY)", layaKeyInput),
      );
      detailHost.append(
        sectionCard("Laya open-source configuration", {
          subtitle: "Run Laya locally for free or connect to a remote GPU host running Laya.",
          badgeNode: laya.installed ? pill("Installed", "ready") : laya.allowed ? pill("Supported", "accent") : pill("Remote only", "warn"),
        }, ...layaChildren),
      );
    }
  }

  for (const model of models) {
    const card = el(
      "button",
      {
        className: "ob-choice-card",
        testid: model.testid,
        attrs: { type: "button", "aria-pressed": String(selectedModel === model.id) },
      },
      el("strong", { text: model.title }),
      el("span", { text: model.desc }),
    );
    card.addEventListener("click", () => {
      selectedModel = model.id;
      ctx.session.decisionChoice = model.id;
      for (const child of choiceGrid.children) {
        child.setAttribute("aria-pressed", String(child === card));
      }
      renderDetails();
    });
    choiceGrid.append(card);
  }

  renderDetails();

  const guardianToggle = el("input", {
    testid: "onboarding-guardian-toggle",
    attrs: { type: "checkbox" },
  });
  guardianToggle.checked = guardian ? Boolean(guardian.enabled) : true;
  const guardianLabel = el(
    "label",
    { className: "ob-checkbox" },
    guardianToggle,
    el("span", { text: "Enable Guardian safety checks with built-in defaults (protects secrets and asks before risky commands)" }),
  );

  const saveBtn = btn("Save decision model", {
    className: "primary",
    testid: "onboarding-decision-save",
    onClick: async (_e, button) => {
      button.disabled = true;
      setStatus(saveStatus, "Saving decision model…");
      try {
        let typesafeAccountId = typesafeSelect.value || null;
        let openaiAccountId = openaiSelect.value || null;
        let layaAccountId = dm.layaAccountId || null;

        if (selectedModel === "typesafe" && typesafeKeyInput.value.trim()) {
          const secretValue = typesafeKeyInput.value.trim();
          typesafeKeyInput.value = "";
          const created = await api("/api/secrets/accounts", {
            method: "POST",
            body: JSON.stringify({
              label: "TypeSafe Jev",
              provider: "typesafe",
              variables: [{ name: "TYPESAFE_AI_API_KEY", kind: "value", value: secretValue }],
            }),
          });
          typesafeAccountId = created.account.id;
        } else if (selectedModel === "openai-decisions" && openaiKeyInput.value.trim()) {
          const secretValue = openaiKeyInput.value.trim();
          openaiKeyInput.value = "";
          const created = await api("/api/secrets/accounts", {
            method: "POST",
            body: JSON.stringify({
              label: "OpenAI Decisions",
              provider: "openai",
              variables: [{ name: "OPENAI_API_KEY", kind: "value", value: secretValue }],
            }),
          });
          openaiAccountId = created.account.id;
        } else if (selectedModel === "laya" && layaKeyInput.value.trim()) {
          const secretValue = layaKeyInput.value.trim();
          layaKeyInput.value = "";
          const created = await api("/api/secrets/accounts", {
            method: "POST",
            body: JSON.stringify({
              label: "Laya server key",
              provider: "custom",
              variables: [{ name: "LAYA_API_KEY", kind: "value", value: secretValue }],
            }),
          });
          layaAccountId = created.account.id;
        }

        const currentSysAi = await api("/api/system-ai");
        await api("/api/system-ai", {
          method: "PUT",
          body: JSON.stringify({
            system: {
              ...currentSysAi.system,
              decision: {
                model: selectedModel,
                typesafeAccountId,
                layaAccountId,
                openaiAccountId,
              },
            },
          }),
        });

        const currentGuardian = await api("/api/guardian");
        const layaUrl = layaUrlInput.value.trim();
        const guardianModel = selectedModel === "typesafe"
          ? "jev"
          : selectedModel === "openai-decisions"
            ? "openai-decisions"
            : layaUrl ? "laya-remote" : "laya-local";
        await api("/api/guardian", {
          method: "PUT",
          body: JSON.stringify({
            settings: {
              ...currentGuardian.settings,
              enabled: guardianToggle.checked,
              model: guardianModel,
              layaUrl,
            },
          }),
        });

        setStatus(saveStatus, "Decision model and Guardian settings saved.", "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(saveStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  container.append(
    sectionCard("Choose your decision model", {
      subtitle: "Power prompt routing, Guardian safety checks, Bob triage, and Bob Master. Optional now (required if you enable Bob Master).",
      badgeNode: dm.ready ? pill("Configured", "ready") : pill("Not configured yet", "warn"),
    },
      el("p", { className: "ob-hint", text: dm.statusMessage }),
      choiceGrid,
    ),
    detailHost,
    sectionCard("Guardian safety defaults", {
      subtitle: "Guardian inspects risky commands and prevents accidental secret leaks using your decision model.",
    }, guardianLabel, el("div", { className: "ob-actions-bar" }, saveBtn), saveStatus),
  );

  return container;
}

export function renderPoolsStep(ctx) {
  const { status } = ctx;
  const container = el("div", { className: "ob-list" });
  const poolStatus = statusLine();

  if (status.pools.length) {
    const existingList = el("div", { className: "ob-list" });
    for (const pool of status.pools) {
      existingList.append(
        el("div", { className: "ob-row" },
          el("div", { className: "ob-row-info" },
            el("strong", { text: pool.name }),
            el("small", { text: `${pool.memberCount} profile${pool.memberCount === 1 ? "" : "s"} in failover order` }),
          ),
          pill("Active", "ready"),
        ),
      );
    }
    container.append(sectionCard("Your connection pools", {}, existingList));
  }

  if (!status.profiles.length) {
    container.append(
      sectionCard("Group accounts for automatic failover", {
        subtitle: "Add signed-in profiles in Step 1 (or Settings → Connections) first, then group them into a pool so conversations fail over automatically when one account hits a rate limit.",
      },
        el("div", { className: "ob-actions-bar" },
          btn("Go back to Step 1", { className: "ghost", onClick: () => ctx.goToStep("harness") }),
        ),
      ),
    );
    return container;
  }

  const nameInput = el("input", { attrs: { type: "text", maxlength: "80", placeholder: "e.g. Primary coding pool", autocomplete: "off" } });
  const checkboxes = [];
  const profileList = el("div", { className: "ob-list" });
  for (const profile of status.profiles) {
    const cb = el("input", { attrs: { type: "checkbox" } });
    cb.value = profile.id;
    cb.checked = true;
    checkboxes.push(cb);
    profileList.append(
      el("label", { className: "ob-checkbox" }, cb, el("span", { text: `${profile.label} (${profile.provider})` })),
    );
  }

  const createBtn = btn("Create pool", {
    className: "primary",
    onClick: async (_e, button) => {
      const name = nameInput.value.trim();
      const profileIds = checkboxes.filter((cb) => cb.checked).map((cb) => cb.value);
      if (!name) {
        setStatus(poolStatus, "Enter a name for the pool.", "warn");
        return;
      }
      if (!profileIds.length) {
        setStatus(poolStatus, "Select at least one profile.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(poolStatus, "Creating pool…");
      try {
        await api("/api/provider-profiles/pools", {
          method: "POST",
          body: JSON.stringify({ name, profileIds, preferredModels: [] }),
        });
        nameInput.value = "";
        setStatus(poolStatus, `Pool "${name}" created.`, "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(poolStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  container.append(
    sectionCard("Create a connection pool", {
      subtitle: "When one profile hits a quota limit or sign-in issue, Joint Bob automatically tries the next profile in the pool.",
    },
      field("Pool name", nameInput),
      el("div", { className: "ob-field" }, el("span", { text: "Profiles in this pool" }), profileList),
      el("div", { className: "ob-actions-bar" }, createBtn),
      poolStatus,
    ),
  );

  return container;
}

export function renderAwsStep(ctx) {
  const { status } = ctx;
  const aws = status.aws;
  const container = el("div", { className: "ob-list" });
  const canMachine = Boolean(aws.machineCredentialsAllowed);

  let mode = ctx.session.awsMode
    || (canMachine ? "instance-role" : "account");
  if (!canMachine && mode !== "account") mode = "account";

  let selectedAccountId = ctx.session.awsAccountId || aws.secrets[0]?.id || "";
  let selectedProfile = ctx.session.awsProfile || aws.profiles[0] || "";

  const modeGrid = el("div", { className: `ob-choice-grid ${canMachine && aws.profiles.length ? "" : "two-col"}`.trim() });
  const detailHost = el("div", { className: "ob-list" });
  const testStatus = statusLine();
  const secretStatus = statusLine();

  const accountSelect = el("select");
  function refillAccounts() {
    accountSelect.replaceChildren();
    if (!aws.secrets.length) {
      accountSelect.append(new Option("No AWS keys in Secrets yet — add one below", ""));
    } else {
      for (const secret of aws.secrets) accountSelect.append(new Option(secret.label, secret.id));
    }
    accountSelect.value = selectedAccountId && aws.secrets.some((s) => s.id === selectedAccountId)
      ? selectedAccountId
      : aws.secrets[0]?.id || "";
    selectedAccountId = accountSelect.value;
    ctx.session.awsAccountId = selectedAccountId;
  }
  accountSelect.addEventListener("change", () => {
    selectedAccountId = accountSelect.value;
    ctx.session.awsAccountId = selectedAccountId;
  });
  refillAccounts();

  const profileSelect = el("select");
  for (const profile of aws.profiles) profileSelect.append(new Option(profile, profile));
  profileSelect.value = selectedProfile;
  profileSelect.addEventListener("change", () => {
    selectedProfile = profileSelect.value;
    ctx.session.awsProfile = selectedProfile;
  });

  const secretLabelInput = el("input", { attrs: { type: "text", maxlength: "64", placeholder: "e.g. Production AWS", autocomplete: "off" } });
  const accessKeyInput = el("input", { attrs: { type: "password", autocomplete: "off", placeholder: "AKIA…" } });
  const secretKeyInput = el("input", { attrs: { type: "password", autocomplete: "new-password", placeholder: "Secret access key" } });

  const saveSecretBtn = btn("Save AWS key to Secrets", {
    className: "primary compact",
    testid: "onboarding-aws-secret-save",
    onClick: async (_e, button) => {
      const label = secretLabelInput.value.trim();
      const keyId = accessKeyInput.value.trim();
      const secretKey = secretKeyInput.value.trim();
      if (!label || !keyId || !secretKey) {
        setStatus(secretStatus, "Enter a label, AWS Access Key ID, and AWS Secret Access Key.", "warn");
        return;
      }
      button.disabled = true;
      setStatus(secretStatus, "Saving encrypted AWS credentials…");
      try {
        accessKeyInput.value = "";
        secretKeyInput.value = "";
        const created = await api("/api/secrets/accounts", {
          method: "POST",
          body: JSON.stringify({
            label,
            provider: "aws",
            variables: [
              { name: "AWS_ACCESS_KEY_ID", kind: "value", value: keyId },
              { name: "AWS_SECRET_ACCESS_KEY", kind: "value", value: secretKey },
            ],
          }),
        });
        secretLabelInput.value = "";
        ctx.session.awsMode = "account";
        ctx.session.awsAccountId = created.account.id;
        ctx.session.aws = {
          credentials: { kind: "account", accountId: created.account.id },
          label: created.account.label,
          verified: false,
        };
        setStatus(secretStatus, `Saved "${created.account.label}" in Secrets.`, "ok");
        await ctx.refreshStatus();
      } catch (error) {
        setStatus(secretStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  function currentCredentials() {
    if (mode === "instance-role") return { credentials: { kind: "instance-role" }, label: `Role of ${status.node.name}` };
    if (mode === "profile") {
      if (!selectedProfile) throw new Error("Choose an AWS CLI profile first.");
      return { credentials: { kind: "profile", name: selectedProfile }, label: selectedProfile };
    }
    if (!selectedAccountId) throw new Error("Save or select an AWS access key from Secrets first.");
    const found = aws.secrets.find((s) => s.id === selectedAccountId);
    return { credentials: { kind: "account", accountId: selectedAccountId }, label: found?.label || "AWS account" };
  }

  function renderModeDetails() {
    detailHost.replaceChildren();
    if (mode === "instance-role") {
      detailHost.append(
        el("div", { className: "ob-card subtle" },
          el("p", {
            className: "ob-hint",
            text: "Recommended when running on EC2 or an AWS host with an attached IAM role — no static access keys needed. Attach the read-only IAM policy below to this instance's role.",
          }),
        ),
      );
    } else if (mode === "profile") {
      detailHost.append(
        sectionCard("Choose an AWS CLI profile", {
          subtitle: "Uses a named profile from this machine's AWS CLI configuration.",
        }, field("AWS CLI profile", profileSelect)),
      );
    } else {
      detailHost.append(
        sectionCard("AWS Access Key (stored in Secrets)", {
          subtitle: "Credentials are stored encrypted in Secrets and never written to preferences or logs.",
        },
          aws.secrets.length ? field("Select saved AWS key", accountSelect) : null,
          el("div", { className: "ob-form-grid" },
            field("Label", secretLabelInput),
            field("AWS_ACCESS_KEY_ID", accessKeyInput),
          ),
          field("AWS_SECRET_ACCESS_KEY", secretKeyInput),
          el("div", { className: "ob-actions-bar" }, saveSecretBtn),
          secretStatus,
        ),
      );
    }
  }

  const modeOptions = [];
  if (canMachine) {
    modeOptions.push({
      id: "instance-role",
      title: "IAM Role (Recommended)",
      desc: "Use the IAM role attached to this host — zero static keys.",
      testid: "onboarding-aws-mode-instance-role",
    });
  }
  modeOptions.push({
    id: "account",
    title: "AWS Access Key (Secrets)",
    desc: "Save an IAM user access key pair encrypted in Secrets.",
    testid: "onboarding-aws-mode-account",
  });
  if (canMachine && aws.profiles.length) {
    modeOptions.push({
      id: "profile",
      title: "AWS CLI Profile",
      desc: `Use a local AWS profile (${aws.profiles.length} detected on this machine).`,
      testid: "onboarding-aws-mode-profile",
    });
  }

  for (const option of modeOptions) {
    const card = el(
      "button",
      {
        className: "ob-choice-card",
        testid: option.testid,
        attrs: { type: "button", "aria-pressed": String(mode === option.id) },
      },
      el("strong", { text: option.title }),
      el("span", { text: option.desc }),
    );
    card.addEventListener("click", () => {
      mode = option.id;
      ctx.session.awsMode = mode;
      for (const child of modeGrid.children) {
        child.setAttribute("aria-pressed", String(child === card));
      }
      renderModeDetails();
    });
    modeGrid.append(card);
  }
  renderModeDetails();

  const testResults = el("div", { className: "ob-list" });
  const testBtn = btn("Test access", {
    className: "primary",
    testid: "onboarding-aws-test",
    onClick: async (_e, button) => {
      button.disabled = true;
      testResults.replaceChildren();
      setStatus(testStatus, "Testing AWS access…");
      try {
        const { credentials, label } = currentCredentials();
        const result = await api("/api/onboarding/aws-test", {
          method: "POST",
          body: JSON.stringify({ credentials, region: null, bill: true }),
        });
        ctx.session.aws = { credentials, label, verified: true, accountId: result.account?.id };
        setStatus(testStatus, `Connected to AWS account ${result.account?.id ?? ""} (${result.account?.arn ?? "verified"}).`, "ok");
        if (result.sources) {
          for (const [source, err] of Object.entries(result.sources)) {
            testResults.append(
              el("div", { className: "ob-row" },
                el("strong", { text: source }),
                err ? pill(String(err), "warn") : pill("OK", "ready"),
              ),
            );
          }
        }
      } catch (error) {
        setStatus(testStatus, error.message, "error");
      } finally {
        button.disabled = false;
      }
    },
  });

  const policyJson = JSON.stringify(aws.policy, null, 2);
  const policyPre = el("pre", { className: "ob-pre", testid: "onboarding-aws-policy-json", text: policyJson });
  const copyPolicyBtn = btn("Copy IAM policy JSON", {
    className: "ghost compact",
    testid: "onboarding-aws-policy-copy",
    onClick: () => copyText(policyJson, "IAM policy copied"),
  });

  const instantJson = JSON.stringify(aws.instantPolicy, null, 2);
  const instantDetails = el(
    "details",
    { className: "ob-details" },
    el("summary", { text: "Optional: Real-time EventBridge/SQS policy (instant security alerts)" }),
    el("div", { className: "ob-details-body" },
      el("p", {
        className: "ob-hint",
        text: "Attach this second IAM policy if you want instant (within seconds) CloudTrail alerts in Control panel. Scoped strictly to joint-bob-events-* resources.",
      }),
      el("pre", { className: "ob-pre", text: instantJson }),
      el("div", { className: "ob-actions-bar" },
        btn("Copy instant alerts policy", {
          className: "ghost compact",
          onClick: () => copyText(instantJson, "Instant alerts policy copied"),
        }),
      ),
    ),
  );

  container.append(
    sectionCard("Cloud & AWS monitoring in Control panel", {
      subtitle: "Track live AWS resources, Cost Explorer spend, anomalies, and CloudTrail security events in Control panel. You can also connect OpenAI organization admin keys in Control panel anytime.",
      badgeNode: aws.monitoredProjectCount > 0
        ? pill(`${aws.monitoredProjectCount} project${aws.monitoredProjectCount === 1 ? "" : "s"} monitored`, "ready")
        : pill("Optional"),
    },
      !canMachine ? el("p", { className: "ob-hint", text: "Machine IAM roles and AWS CLI profiles are restricted to the node administrator. Use an AWS Access Key in Secrets below." }) : null,
      modeGrid,
    ),
    detailHost,
    sectionCard("Required AWS permissions (read-only)", {
      subtitle: "Attach this read-only IAM policy to your role or user so Control panel can read costs, running services, and CloudTrail activity.",
    },
      policyPre,
      el("div", { className: "ob-actions-bar" }, copyPolicyBtn, testBtn),
      testStatus,
      testResults,
      instantDetails,
    ),
  );

  return container;
}
