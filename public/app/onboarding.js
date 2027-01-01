import { api } from "./api.js";
import { highlightBobFab, updateBobOnboardingBadge } from "./bob-page.js";
import { btn, el, renderAwsStep, renderDecisionStep, renderHarnessStep, renderPoolsStep } from "./onboarding-steps-core.js";
import { renderAidlcStep, renderBobMasterStep, renderClusterStep, renderReadyStep, renderWorkspaceStep } from "./onboarding-steps-features.js";
import { toast } from "./shell.js";

const ALL_STEPS = [
  {
    id: "harness",
    label: "Coding agents",
    title: "Welcome to Joint Bob",
    subtitle: "Choose how you'll use Joint Bob and connect at least one coding agent to get started.",
    adminOnly: false,
    optional: false,
    render: renderHarnessStep,
  },
  {
    id: "decision",
    label: "Decision model",
    title: "Decision model & Guardian",
    subtitle: "Pick the lightweight decision model that powers prompt routing, Guardian safety checks, and Bob.",
    adminOnly: true,
    optional: true,
    render: renderDecisionStep,
  },
  {
    id: "pools",
    label: "Connection pools",
    title: "Connection pools",
    subtitle: "Group signed-in provider accounts so turns automatically fail over when quotas run out.",
    adminOnly: true,
    optional: true,
    render: renderPoolsStep,
  },
  {
    id: "aws",
    label: "Cloud monitoring",
    title: "AWS & cloud monitoring",
    subtitle: "Connect AWS read-only credentials for live resource tracking, spend, and security alerts in Control panel.",
    adminOnly: false,
    optional: true,
    render: renderAwsStep,
  },
  {
    id: "cluster",
    label: "Clusters & team",
    title: "Multi-machine & team sharing",
    subtitle: "Connect your machines or teammates securely over VPN, Tailscale, HTTPS, or Joint Bob Relay.",
    adminOnly: true,
    optional: true,
    render: renderClusterStep,
  },
  {
    id: "workspace",
    label: "Workspace & project",
    title: "Workspace, project & Git",
    subtitle: "Create your first workspace and project, attach Control panel monitoring, and optionally connect GitHub.",
    adminOnly: false,
    optional: false,
    render: renderWorkspaceStep,
  },
  {
    id: "aidlc",
    label: "AI-DLC",
    title: "AI-DLC workflow",
    subtitle: "Optional structured workflow with role prompts, human sign-off rules, and safe auto-merge defaults.",
    adminOnly: true,
    optional: true,
    render: renderAidlcStep,
  },
  {
    id: "bob-master",
    label: "Bob Master",
    title: "Bob Master (macOS)",
    subtitle: "Optional Mac companion for voice commands and desktop automation.",
    adminOnly: true,
    optional: true,
    render: renderBobMasterStep,
  },
  {
    id: "ready",
    label: "Ready & Meet Bob",
    title: "You're ready to go",
    subtitle: "Turn on notifications, meet Bob, and send your first question.",
    adminOnly: false,
    optional: false,
    render: renderReadyStep,
  },
];

const TRACK_RECOMMENDED = {
  "solo-dev": new Set(["decision", "pools", "workspace", "aidlc"]),
  "team-dev": new Set(["cluster", "decision", "pools", "workspace", "aidlc"]),
  "cloud-dashboards": new Set(["aws", "decision", "workspace", "ready"]),
};

let statusData = null;
let currentStepId = "harness";
let currentTrack = null;
let skippedSteps = new Set();
let sessionState = {};
let stepCleanups = [];
let initializedDialog = false;

function dialogEl() {
  return document.getElementById("onboardingDialog");
}

function runStepCleanups() {
  for (const fn of stepCleanups) {
    try { fn(); } catch { /* ignore cleanup errors */ }
  }
  stepCleanups = [];
}

function stepsForStatus(status) {
  if (status?.isAdmin) return ALL_STEPS;
  return ALL_STEPS.filter((step) => !step.adminOnly);
}

function isStepDone(stepId, status) {
  if (!status) return false;
  switch (stepId) {
    case "harness": return status.readyHarnessCount > 0;
    case "decision": return Boolean(status.decisionModel?.ready);
    case "pools": return (status.pools?.length ?? 0) > 0;
    case "aws": return (status.aws?.monitoredProjectCount ?? 0) > 0 || (status.aws?.secrets?.length ?? 0) > 0 || Boolean(sessionState.aws?.verified);
    case "cluster": return (status.cluster?.clusters?.length ?? 0) > 0;
    case "workspace": return (status.projects?.length ?? 0) > 0;
    case "aidlc": return Boolean(status.aidlc?.configured);
    case "bob-master": return Boolean(status.bobMaster?.configured);
    case "ready": return Boolean(status.preference?.completedAt);
    default: return false;
  }
}

function countRemainingOptional(status) {
  if (!status) return 0;
  const steps = stepsForStatus(status).filter((step) => step.optional);
  let remaining = 0;
  for (const step of steps) {
    if (step.id === "bob-master" && !status.bobMaster?.supported) continue;
    if (!isStepDone(step.id, status)) remaining += 1;
  }
  return remaining;
}

async function persistState(patch) {
  const { preference } = await api("/api/onboarding/state", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
  if (statusData) statusData.preference = preference;
  return preference;
}

function closeDialogNode() {
  runStepCleanups();
  const dialog = dialogEl();
  if (dialog?.open) dialog.close();
}

async function dismissOnboarding() {
  closeDialogNode();
  try {
    await persistState({
      dismissedAt: new Date().toISOString(),
      lastStep: currentStepId,
      skippedSteps: [...skippedSteps],
    });
  } catch (error) {
    console.warn("Could not save onboarding dismiss state", error);
  }
  const remaining = countRemainingOptional(statusData);
  updateBobOnboardingBadge(remaining);
  highlightBobFab("Reopen Setup guide anytime from Bob's icon.");
}

async function completeOnboarding({ highlight = true } = {}) {
  closeDialogNode();
  try {
    await persistState({
      completedAt: new Date().toISOString(),
      lastStep: "ready",
      skippedSteps: [...skippedSteps],
    });
  } catch (error) {
    console.warn("Could not save onboarding completion state", error);
  }
  const remaining = countRemainingOptional(statusData);
  updateBobOnboardingBadge(remaining);
  if (highlight) {
    highlightBobFab("Reopen Setup guide anytime from Bob's icon.");
  }
}

function renderWizard() {
  const dialog = dialogEl();
  if (!dialog || !statusData) return;
  runStepCleanups();

  const steps = stepsForStatus(statusData);
  if (!steps.some((step) => step.id === currentStepId)) {
    currentStepId = steps[0].id;
  }
  const activeIndex = steps.findIndex((step) => step.id === currentStepId);
  const activeStep = steps[activeIndex];
  const recommendedSet = currentTrack ? TRACK_RECOMMENDED[currentTrack] : null;

  const railSteps = el("ol", { className: "ob-steps" });
  for (const [index, step] of steps.entries()) {
    const done = isStepDone(step.id, statusData);
    const active = step.id === activeStep.id;
    const isRecommended = Boolean(recommendedSet?.has(step.id));

    let tagText = "";
    let tagClass = "ob-step-tag";
    if (done) {
      tagText = "Done";
      tagClass += " done";
    } else if (skippedSteps.has(step.id)) {
      tagText = "Skipped";
    } else if (isRecommended) {
      tagText = "Recommended";
      tagClass += " recommended";
    } else if (step.optional) {
      tagText = "Optional";
    }

    const button = el(
      "button",
      {
        className: "ob-step-btn",
        testid: `onboarding-step-${step.id}`,
        attrs: {
          type: "button",
          ...(active ? { "aria-current": "step" } : {}),
        },
      },
      el("span", { className: "ob-step-index", text: done ? "✓" : String(index + 1) }),
      el(
        "span",
        { className: "ob-step-meta" },
        el("span", { className: "ob-step-label", text: step.label }),
        tagText ? el("span", { className: tagClass, text: tagText }) : null,
      ),
    );
    button.dataset.done = String(done);
    button.addEventListener("click", () => {
      void goToStep(step.id);
    });
    railSteps.append(el("li", {}, button));
  }

  const brandMark = el("span", { className: "ob-brand-mark", attrs: { "aria-hidden": "true" } });
  const logo = document.createElement("img");
  logo.src = "/icon-mark.svg";
  logo.alt = "";
  logo.width = 20;
  logo.height = 20;
  brandMark.append(logo);

  const rail = el(
    "aside",
    { className: "ob-rail", attrs: { "aria-label": "Setup steps" } },
    el(
      "div",
      { className: "ob-brand" },
      brandMark,
      el(
        "div",
        { className: "ob-brand-copy" },
        el("strong", { text: "Setup guide" }),
        el("span", { text: statusData.node?.name || "Joint Bob" }),
      ),
    ),
    railSteps,
    el("p", {
      className: "ob-rail-foot",
      text: "You can close this anytime and reopen it from Bob's floating icon in the corner.",
    }),
  );

  const closeBtn = btn("Close", {
    className: "ghost ob-close-btn",
    testid: "onboarding-close",
    title: "Close setup guide (reopen anytime from Bob's icon)",
    onClick: () => void dismissOnboarding(),
  });

  const header = el(
    "header",
    { className: "ob-header" },
    el(
      "div",
      { className: "ob-header-copy" },
      el("span", { className: "ob-eyebrow", text: `Step ${activeIndex + 1} of ${steps.length}` }),
      el("h2", { text: activeStep.title, attrs: { id: "onboardingHeading" } }),
      el("p", { className: "ob-subtitle", text: activeStep.subtitle }),
    ),
    closeBtn,
  );

  const ctx = {
    status: statusData,
    track: currentTrack,
    session: sessionState,
    registerCleanup(fn) { stepCleanups.push(fn); },
    render: renderWizard,
    goToStep,
    closeSilently: closeDialogNode,
    completeOnboarding,
    async selectTrack(trackId) {
      currentTrack = trackId;
      await persistState({ track: trackId });
      renderWizard();
    },
    async refreshStatus({ check = false } = {}) {
      statusData = await api(check ? "/api/onboarding/status?check=1" : "/api/onboarding/status");
      updateBobOnboardingBadge(countRemainingOptional(statusData));
      renderWizard();
    },
  };

  const body = el("div", { className: "ob-body" }, activeStep.render(ctx));

  const isFirst = activeIndex === 0;
  const isLast = activeIndex === steps.length - 1;
  const canLeaveHarness = statusData.readyHarnessCount > 0 || Boolean(sessionState.exploreWithoutHarness);

  const backBtn = btn("Back", {
    className: "ghost",
    testid: "onboarding-back",
    disabled: isFirst,
    onClick: () => {
      if (!isFirst) void goToStep(steps[activeIndex - 1].id);
    },
  });

  const footerLeft = el("div", { className: "ob-footer-left" }, backBtn);
  const footerRight = el("div", { className: "ob-footer-right" });

  if (activeStep.id === "harness") {
    const quickStartBtn = btn("Quick start →", {
      className: "ghost",
      testid: "onboarding-quick-start",
      disabled: !canLeaveHarness,
      title: canLeaveHarness
        ? "Skip optional steps and jump straight to Workspace & Project"
        : "Connect a coding agent or click 'Explore without a harness' first",
      onClick: async () => {
        for (const step of steps) {
          if (step.optional && !isStepDone(step.id, statusData)) {
            skippedSteps.add(step.id);
          }
        }
        try {
          await persistState({ skippedSteps: [...skippedSteps], lastStep: "workspace" });
        } catch (error) {
          console.warn("Could not persist Quick start state", error);
        }
        currentStepId = "workspace";
        renderWizard();
      },
    });
    footerRight.append(quickStartBtn);
  }

  if (!isLast && activeStep.optional) {
    const skipBtn = btn("Skip for now", {
      className: "ghost",
      testid: "onboarding-skip",
      onClick: async () => {
        skippedSteps.add(activeStep.id);
        const nextId = steps[activeIndex + 1].id;
        try {
          await persistState({ skippedSteps: [...skippedSteps], lastStep: nextId });
        } catch (error) {
          console.warn("Could not save skipped step", error);
        }
        currentStepId = nextId;
        renderWizard();
      },
    });
    footerRight.append(skipBtn);
  }

  if (!isLast) {
    const nextBtn = btn("Next", {
      className: "primary",
      testid: "onboarding-next",
      disabled: activeStep.id === "harness" && !canLeaveHarness,
      onClick: () => void goToStep(steps[activeIndex + 1].id),
    });
    footerRight.append(nextBtn);
  }

  const footer = el("footer", { className: "ob-footer" }, footerLeft, footerRight);
  const main = el("div", { className: "ob-main" }, header, body, footer);
  const shell = el("div", { className: "ob-shell" }, rail, main);

  const existingShell = dialog.querySelector(":scope > .ob-shell");
  if (existingShell) existingShell.replaceWith(shell);
  else dialog.prepend(shell);
}

async function goToStep(stepId) {
  currentStepId = stepId;
  renderWizard();
  try {
    await persistState({ lastStep: stepId });
  } catch (error) {
    console.warn("Could not save onboarding step", error);
  }
}

function wireDialogEvents() {
  if (initializedDialog) return;
  const dialog = dialogEl();
  if (!dialog) return;
  initializedDialog = true;
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    void dismissOnboarding();
  });
}

export async function openOnboarding(options = {}) {
  wireDialogEvents();
  const dialog = dialogEl();
  if (!dialog) return;

  try {
    statusData = await api("/api/onboarding/status");
  } catch (error) {
    toast.error(`Could not load setup guide: ${error.message}`);
    return;
  }

  const pref = statusData.preference;
  currentTrack = pref?.track ?? currentTrack ?? null;
  skippedSteps = new Set(pref?.skippedSteps ?? []);
  const steps = stepsForStatus(statusData);
  const requested = options.step || (options.force ? null : pref?.lastStep);
  currentStepId = requested && steps.some((step) => step.id === requested) ? requested : steps[0].id;

  updateBobOnboardingBadge(countRemainingOptional(statusData));
  renderWizard();

  if (!dialog.open) {
    dialog.showModal();
  }
}

export async function maybeOpenOnboardingOnBoot() {
  wireDialogEvents();
  const dialog = dialogEl();
  if (!dialog) return;
  if (document.querySelector("dialog[open]")) return;

  try {
    statusData = await api("/api/onboarding/status");
  } catch (error) {
    console.warn("Could not check onboarding status", error);
    return;
  }

  updateBobOnboardingBadge(countRemainingOptional(statusData));
  if (!statusData.shouldAutoOpen) return;
  if (document.querySelector("dialog[open]")) return;

  const pref = statusData.preference;
  currentTrack = pref?.track ?? null;
  skippedSteps = new Set(pref?.skippedSteps ?? []);
  const steps = stepsForStatus(statusData);
  currentStepId = pref?.lastStep && steps.some((step) => step.id === pref.lastStep) ? pref.lastStep : steps[0].id;

  renderWizard();
  if (!dialog.open) {
    dialog.showModal();
  }
}
