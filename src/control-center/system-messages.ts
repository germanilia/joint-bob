import type { ProductionGuardStatus } from "../guardian/production-rule.js";

/**
 * Something the system itself found wrong: a missing key, a harness nobody signed in, a machine that does not answer.
 * They sit first in the control center's list, whatever else it shows, until the cause is gone; nobody can dismiss them.
 * `steps` and `why` are plain text; a `code` span is marked with backticks.
 */
export interface SystemMessage {
  id: string;
  /** "error": something does not work. "warn": it works, but not as it should. */
  severity: "error" | "warn";
  title: string;
  /** One line for the list. */
  short: string;
  /** Where the cause is, for the line under the title. */
  where: string;
  why: string;
  steps: string[];
  /** The button that goes to the fix: which screen it opens. */
  action: { label: string; open: "bob-settings" | "settings-guardian" | "settings-cluster" | "settings-harnesses" | "aidlc"; projectId?: string } | null;
}

/** What the server found out about itself; `systemMessages` turns it into messages, and nothing else decides what is shown. */
export interface SystemFacts {
  classifier: "typesafe" | "laya";
  /** Whether a decision model could be set up with the keys the projects have. */
  decisionModelReady: boolean;
  guardian: ProductionGuardStatus;
  /** With Guardian off here: the relays or clusters whose rule covers some projects, and the projects nothing covers. */
  guardianCoveredBy?: string[];
  guardianUncovered?: string[];
  /** Claude Code is installed here but reports that nobody is signed in. */
  claudeSignedOut: boolean;
  /** Machines of the person's own that do not answer, with how many of their conversations run there. */
  machinesAway: Array<{ id: string; name: string; conversations: number }>;
  /** A newer AWS AI-DLC than this machine has, and a project that follows it. */
  aidlcUpdate?: { version: string; projectId: string; projectName: string; failure: string | null } | null;
}

const GUARDIAN: Record<Exclude<ProductionGuardStatus, "on">, { title: string; why: string }> = {
  "guardian-off": { title: "Guardian is off", why: "This machine does not check for severe damage or credential disclosure unless a shared policy covers the project." },
  "rule-off": { title: "Guardian's severe-action rule is off", why: "Guardian is on, but the rule for severe damage and credential disclosure is off or does not stop risky actions." },
  "rule-missing": { title: "Guardian has no severe-action rule", why: "Guardian is on, but its severe-action rule is missing." },
};

export function systemMessages(facts: SystemFacts): SystemMessage[] {
  const messages: SystemMessage[] = [];
  if (facts.claudeSignedOut) {
    messages.push({
      id: "claude-signed-out", severity: "error", title: "Claude Code is not signed in on this machine", short: "Claude conversations cannot run here", where: "This machine",
      why: "Claude Code is installed, but nobody is signed in to it. A message to a Claude conversation here fails until someone signs in.",
      steps: ["Open a terminal on this machine and run `claude login`.", "Finish the sign-in in the browser it opens, or choose a subscription pool in `Settings → Harnesses`.", "Press Check again."],
      action: { label: "Open Settings → Harnesses", open: "settings-harnesses" },
    });
  }
  if (!facts.decisionModelReady) {
    const variable = facts.classifier === "typesafe" ? "TYPESAFE_AI_API_KEY" : "LAYA_API_KEY";
    const name = facts.classifier === "typesafe" ? "TypeSafe" : "Laya";
    messages.push({
      id: "decision-model", severity: "warn", title: "The decision model has no key", short: "Bob answers with his own agent, slower and less sure", where: "Bob's settings",
      why: `Bob uses ${name} to decide where a message goes. Without a key he falls back to his own agent: it works, but every message is slower and costs more.`,
      steps: [`Attach a secret named \`${variable}\` to one of your projects (\`Settings → Secrets\`).`, `Open \`Bob's settings → Decision model\` and check that ${name} is chosen.`, "Press Check again."],
      action: { label: "Open Bob's settings", open: "bob-settings" },
    });
  }
  if (facts.guardian !== "on") {
    const found = GUARDIAN[facts.guardian];
    const uncovered = facts.guardianUncovered ?? [], coveredBy = facts.guardianCoveredBy ?? [];
    if (uncovered.length) {
      const count = `${uncovered.length} project${uncovered.length === 1 ? '' : 's'}`;
      messages.push({
        id: 'guardian', severity: 'warn', title: `Severe-action checks missing in ${count}`, short: `Not checked in ${count}`, where: uncovered.join(', '),
        why: `No severe-action rule covers: ${uncovered.join(', ')}.${coveredBy.length ? ` Other projects are protected by ${coveredBy.join(', ')}.` : ''}`,
        steps: ['Check which cluster each listed project is shared with.', 'On the cluster manager, open `Settings → Cluster → Policy & pools` and check the Guardian rule or its inherited source.', 'For an unshared project, use `Settings → Guardian` on its machine.'],
        action: { label: 'Open cluster settings', open: 'settings-cluster' },
      });
    } else {
      messages.push({
        id: "guardian", severity: "warn", title: found.title, short: "Severe damage or credential disclosure is not checked", where: "Settings → Guardian",
        why: found.why,
        steps: ["Open `Settings → Guardian`.", "Turn Guardian on and enable `Severe damage or credential disclosure`.", "Press Check again."],
        action: { label: "Open Guardian settings", open: "settings-guardian" },
      });
    }
  }
  for (const machine of facts.machinesAway) {
    const running = machine.conversations === 1 ? "1 conversation runs" : `${machine.conversations} conversations run`;
    messages.push({
      id: `machine-away:${machine.id}`, severity: "warn", title: `${machine.name} is offline`, short: machine.conversations ? `${running} there and cannot be reached` : "It does not answer", where: machine.name,
      why: "This machine does not answer. Its work is safe; it carries on when the machine is back.",
      steps: ["Check that the machine is on and online (`tailscale status` shows it, if you use Tailscale).", "On the machine, restart Joint Bob.", "Press Check again, or move its conversations to this machine from the control center."],
      action: { label: "Open Settings → Cluster", open: "settings-cluster" },
    });
  }
  if (facts.aidlcUpdate) {
    const { version, projectId, projectName, failure } = facts.aidlcUpdate;
    messages.push({
      id: "aidlc-update", severity: "warn", title: `AI-DLC ${version} from AWS is available`, short: failure ? "It could not be installed by itself" : "This machine has an older one", where: projectName,
      why: failure ? `Joint Bob tried to install it and AWS's tool said: ${failure}` : "Projects set up with AI-DLC here still use the older version. They work, without what AWS changed since.",
      steps: ["Open AI-DLC and go to `AWS updates`.", "Read what is new, then choose Update, or keep the project on its version with a pin.", "To have new versions installed by themselves, tick that in the same step."],
      action: { label: "Open AI-DLC", open: "aidlc", projectId },
    });
  }
  return messages;
}
