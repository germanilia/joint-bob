// The AI-DLC wizard's last step: everything saving would create, change or remove, with the right to create each
// webhook already checked. Nothing happens until the person approves it.
import { jobName, startText, tagged } from "./aidlc-import.js";
import { makeNode } from "./relay-ui.js";
import { secretAccounts } from "./secrets.js";

const accountName = (id) => secretAccounts.find((account) => account.id === id)?.label ?? "an account of this project";

function line(kind, badge, title, detail) {
  const row = tagged(makeNode("li", `aidlc-plan-row ${kind}`), `aidlc-plan-${kind}`);
  const text = makeNode("div");
  text.append(makeNode("strong", "", title), makeNode("div", "aidlc-example", detail));
  row.append(makeNode("span", "aidlc-badge", badge), text);
  return row;
}

function section(title, rows, empty, testid) {
  const box = tagged(makeNode("section", "aidlc-connection"), testid);
  box.append(makeNode("strong", "", title));
  if (!rows.length) box.append(makeNode("div", "aidlc-example", empty));
  else { const list = makeNode("ul", "aidlc-plan-list"); list.append(...rows); box.append(list); }
  return box;
}

function automationRows(wizard, { save, remove }) {
  const rows = save.map((item) => {
    const signsIn = item.accountIds.length ? `Signs in with ${item.accountIds.map(accountName).join(", ")}.` : "No account chosen for it.";
    const starts = `Starts: ${startText(item).toLowerCase()}. ${signsIn}`;
    const name = jobName(wizard, item.slotKey);
    if (!item.changes) return line("create", "Create", name, starts);
    return item.changes.length ? line("change", "Change", name, `Changes: ${item.changes.join(", ")}. ${starts}`) : line("same", "No change", name, starts);
  });
  rows.push(...remove.map((item) => line("remove", "Delete", item.name, "AI-DLC made it, and it is no longer wanted.")));
  for (const [slotKey, links] of Object.entries(wizard.bindings.existing)) {
    rows.push(...links.map((link) => line("yours", "Yours", link.name, `Does ${jobName(wizard, slotKey)}. It is not changed.`)));
  }
  return rows;
}

function webhookRows(wizard, { create, manual, remove, keep }) {
  const name = (slotKey) => jobName(wizard, slotKey);
  const rows = create.map((hook) => {
    const where = hook.server ? `${hook.server}/${hook.repository}` : hook.repository;
    const local = hook.privately ? " That address works only on this machine's network, and a GitLab administrator may have to allow webhooks to it." : "";
    const what = `In ${where}, with ${accountName(hook.accountId)}. Events: ${hook.events.join(", ")}. It will call ${hook.calls}.${local}`;
    const { allowed, reason } = hook.permission;
    if (allowed) return line("create", "Create", name(hook.slotKey), `${what} The account's right to create it is checked.`);
    if (allowed === null) return line("unsure", "Create, unchecked", name(hook.slotKey), `${what} Not certain: ${reason}.`);
    return line("refused", "Will fail", name(hook.slotKey), `${what} ${reason[0].toUpperCase()}${reason.slice(1)}. You would get the address to add yourself.`);
  });
  rows.push(...manual.map((item) => line("manual", "You add it", name(item.slotKey), `${item.problem ? `${item.problem}. ` : ""}Where: ${item.place}. The address is shown after you approve.`)));
  rows.push(...remove.map((hook) => line("remove", "Remove", name(hook.slotKey), `The webhook Joint Bob created in ${hook.repository}.`)));
  rows.push(...keep.map((hook) => line("same", "No change", name(hook.slotKey), `Stays connected in ${hook.repository}.`)));
  return rows;
}

/** What needs the person's attention before approving. */
function warnings(ctx, plan) {
  const nodes = [];
  if (plan.missing) nodes.push(ctx.unfinishedNote(plan.missing));
  nodes.push(...plan.problems.map((problem) => tagged(makeNode("p", "aidlc-warning", `${problem}.`), "aidlc-plan-problem")));
  const refused = plan.webhooks.create.filter((hook) => hook.permission.allowed === false);
  if (refused.length) {
    const reasons = [...new Set(refused.map((hook) => `${hook.repository}: ${hook.permission.reason}`))];
    nodes.push(tagged(makeNode("p", "aidlc-warning", `${refused.length === 1 ? "1 webhook" : `${refused.length} webhooks`} cannot be created with the chosen account. ${reasons.join("; ")}. Fix the right or choose another account before approving, or approve and add the address yourself.`), "aidlc-plan-warning"));
  }
  if (ctx.wizard.existingErrors.length) nodes.push(makeNode("p", "aidlc-warning", `Some automations of this project could not be read, so check for duplicates. ${ctx.wizard.existingErrors.join(" ")}`));
  return nodes;
}

export async function renderPlanStep(container, ctx) {
  const panel = tagged(makeNode("div", "aidlc-plan", "Working out the plan and checking the accounts' rights…"), "aidlc-preview-panel");
  container.append(panel);
  const plan = await ctx.loadPlan();
  // The person moved to another step meanwhile.
  if (!panel.isConnected) return;
  const { wizard } = ctx;
  const files = [...plan.files.write.map((path) => line("create", "Write", path, "In the repository.")), ...plan.files.remove.map((path) => line("remove", "Delete", path, "From the repository."))];
  panel.replaceChildren(
    ...warnings(ctx, plan),
    ...(plan.local
      ? [tagged(makeNode("p", "aidlc-suggestion-banner", "Local only: AI-DLC conversations on this machine. No automations, webhooks or CI workflows are created, changed or removed. Untick “Local only” later to add them."), "aidlc-plan-local")]
      : [section("Automations", automationRows(wizard, plan.automations), "None.", "aidlc-plan-automations"), section("Webhooks", webhookRows(wizard, plan.webhooks), "None to create or remove.", "aidlc-plan-webhooks")]),
    section("Repository: one local commit, not pushed", files, "No files change.", "aidlc-plan-files"),
    makeNode("p", "compact-copy", "Nothing is created, changed or removed until you choose Approve and apply."),
  );
  ctx.approvable(!plan.missing);
}
