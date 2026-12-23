// The AI-DLC wizard's "AWS updates" step: which version of AWS's own AI-DLC this machine and project use, and the
// ways to move it. The buttons act at once; only "install by itself" is a setting that is saved with the rest.
import { tagged } from "./aidlc-import.js";
import { field, helpText } from "./aidlc-sources.js";
import { api } from "./api.js";
import { makeButton, makeNode } from "./relay-ui.js";
import { toast } from "./shell.js";

const RELEASES = "https://github.com/awslabs/aidlc-workflows/releases";

const address = (wizard) => `/api/projects/${encodeURIComponent(wizard.project.id)}/aidlc/framework`;

function versionList({ installed, latest, pinned, files, problem }) {
  const rows = [
    ["This machine", installed ?? "not installed"],
    ["Newest from AWS", latest ?? `not known. ${problem}`],
    ["This project", pinned ? `stays on ${pinned}` : "follows this machine"],
    ["Its AI-DLC files", files.length ? files.map((file) => `${file.harness} ${file.version}`).join(", ") : "none yet. The first AI-DLC conversation asks before it adds them"],
  ];
  const list = tagged(makeNode("dl", "aidlc-versions"), "aidlc-framework-versions");
  for (const [name, value] of rows) list.append(makeNode("dt", "", name), makeNode("dd", "", value));
  return list;
}

const wait = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

/** Reads the status, waiting for a change that is running. Null: the person went to another step meanwhile. */
async function readStatus(wizard, box, asked) {
  let status = await api(address(wizard));
  const mine = asked || status.working;
  while (status.working) {
    box.replaceChildren(tagged(makeNode("p", "aidlc-suggestion-banner", "Working on it. A download from AWS can take a few minutes. You can go on with the other steps."), "aidlc-framework-working"));
    await wait(2_000);
    if (!box.isConnected) return null;
    status = await api(address(wizard));
  }
  return { status, outcome: mine ? status.outcome : null };
}

/** `asked`: the person just asked for a change, so how it ended is shown; an older ending is not. */
async function show(wizard, box, asked = false) {
  const read = await readStatus(wizard, box, asked);
  if (read && box.isConnected) paint(wizard, box, read.status, read.outcome);
}

async function act(wizard, box, body) {
  try {
    await api(address(wizard), { method: "POST", body: JSON.stringify(body) });
    await show(wizard, box, true);
  } catch (error) { toast.error(error.message); }
}

function paint(wizard, box, status, outcome) {
  const { installed, latest, updateAvailable, pinned } = status;
  const notes = makeNode("a", "", "What AWS changed in each version");
  Object.assign(notes, { href: RELEASES, target: "_blank", rel: "noopener" });

  const machine = makeNode("section", "aidlc-connection");
  machine.append(makeNode("strong", "", "Versions"), versionList(status));
  if (outcome) machine.append(tagged(makeNode("p", outcome.ok ? "aidlc-suggestion-banner" : "aidlc-warning", outcome.message), "aidlc-framework-outcome"));
  if (!installed) machine.append(makeButton(`Install AI-DLC${latest ? ` ${latest}` : ""} on this machine`, "aidlc-framework-update", () => act(wizard, box, { action: "update" }), "primary"));
  else if (updateAvailable) machine.append(makeButton(`Update this machine to ${latest}`, "aidlc-framework-update", () => act(wizard, box, { action: "update" }), "primary"));
  machine.append(helpText("This is AWS's own tool, used by every project on this machine that is not kept on a version. Such a project brings its files up to date in its next AI-DLC conversation, which asks before it commits them. Other machines have their own copy."), notes);

  const follow = makeNode("section", "aidlc-connection");
  const automatic = makeNode("label", "checkbox-row");
  const input = tagged(makeNode("input"), "aidlc-framework-auto");
  input.type = "checkbox";
  input.checked = wizard.config.upstream.autoUpdate;
  input.addEventListener("change", () => { wizard.config.upstream.autoUpdate = input.checked; });
  automatic.append(input, "Install new AWS versions by themselves");
  follow.append(makeNode("strong", "", "New versions"), automatic,
    helpText("Joint Bob looks once a day. Without this it only tells you, in the control center, that a new version is there. The choice is saved with your other settings, and does nothing while the project is kept on a version."));

  const keep = makeNode("section", "aidlc-connection");
  const version = makeNode("input");
  version.value = pinned ?? installed ?? latest ?? "";
  version.placeholder = "2.12.0";
  keep.append(makeNode("strong", "", "Keep this project on one version"), field("Version", version, "aidlc-framework-version"),
    makeButton("Keep the project on it", "aidlc-framework-pin", () => act(wizard, box, { action: "pin", version: version.value.trim() })));
  if (pinned) keep.append(makeButton("Follow this machine again", "aidlc-framework-unpin", () => act(wizard, box, { action: "unpin" })));
  keep.append(helpText("Everyone who works on the project then uses this version, also after AWS releases a newer one. It changes files in the project at once; commit them so the others have it."));
  box.replaceChildren(machine, follow, keep);
}

export async function renderFrameworkStep(container, { wizard }) {
  const box = tagged(makeNode("div", "aidlc-accounts", "Looking up AWS's versions…"), "aidlc-framework");
  container.append(box);
  await show(wizard, box);
}
