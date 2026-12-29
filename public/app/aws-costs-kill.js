// The kill switch of an account on the Control panel: its part of the account's settings, the button that opens it, and the
// box that shows who and what would go, asks for the account's name, and tells how far it is. The machine that reads the
// account does the work (src/server/aws-cost-kill.ts), and goes on when nobody looks.
import { accessFields, policyPart } from "./aws-costs-access.js";
import { grid, hint } from "./aws-costs-fields.js";
import { count, el, refill, serviceOf, stateIcon, timestamp, whyNot } from "./aws-costs-format.js";
import { field, input, switchRow, textarea } from "./automation-trigger.js";
import { makeButton } from "./relay-ui.js";

/** What the switch takes away from an account of each service, in words. */
const KILLS = {
  aws: {
    one: "IAM user", act: "Delete", done: "deleted", title: "Kill switch: delete all IAM users", where: ({ awsId }) => `AWS account ${awsId}`, about: "It deletes the IAM users of the account with all they have: access keys, passwords and rights. This cannot be undone.",
    keep: ["Users that stay", "deploy-bot", "Their exact names, one in each line. The users that Joint Bob reads the accounts of this page with always stay."],
    besides: "Roles, people of IAM Identity Center and the root user are no IAM users and stay. Whoever already took a role keeps it until that session ends.",
    needs: ({ killPolicy }) => policyPart(killPolicy, "aws-kill-policy", "The permissions the kill switch needs", "An IAM policy. Whoever has it can delete every user, so give it to a user or a role that is used for nothing else, and choose that above."),
  },
  openai: {
    one: "API key", act: "Revoke", done: "revoked", title: "Kill switch: revoke all API keys", where: ({ title: name, awsId }) => `OpenAI, ${name} (${awsId})`, about: "It revokes the API keys of all projects and the admin keys of the organization. This cannot be undone.",
    keep: ["Keys that stay", "Production", "Names of keys, of who owns them or of projects, one in each line. The admin keys that Joint Bob uses always stay."],
    besides: "A revoked key mostly stops within seconds, and after 15 minutes at the latest. Whoever can sign in to OpenAI can make new keys.",
    needs: () => hint("The admin key has to be allowed to delete keys. With one that can only read, the switch shows the keys and revokes none."),
  },
};

// ---- the part of an account's editor ----

const MOST_KEPT = 200, KEPT_LENGTH = 200;
function keptIn(control, label) {
  const names = [...new Set(control.value.split("\n").map((name) => name.trim()).filter(Boolean))];
  if (names.length > MOST_KEPT) throw new Error(`“${label}” takes up to ${MOST_KEPT}`);
  if (names.some((name) => name.length > KEPT_LENGTH)) throw new Error(`“${label}” takes up to ${KEPT_LENGTH} characters in each line`);
  return names;
}

export function killPart(ctx, account) {
  const { kill } = account, service = serviceOf(account), { title, done, keep: [label, example, words], needs } = KILLS[service], options = ctx.options();
  const none = (why) => ({ element: el("fieldset", { className: "aws-fieldset" }, el("legend", {}, "Kill switch"), hint(why)), read: () => undefined });
  if (options.killPolicy === null) return none("It is for whoever set these costs up and for the admins of the machines that have this project. One that is set up stays as it is.");
  // A machine with an earlier version has none, and refuses settings with one.
  if (!options.killPolicy) return none(`${ctx.machine().name} runs an older Joint Bob, which has none yet. Update it to set one up here.`);
  const on = switchRow(title, `For an emergency, such as a key that leaked. The account gets a button that first shows what would go. Nothing is ${done} before you type the account's name, and no alert ever does it.`, "aws-kill-on", true), keep = Object.assign(textarea(2), { value: (kill?.keep ?? []).join("\n"), placeholder: example, dir: "auto" });
  const { fields, read } = accessFields(ctx, service, { now: kill?.credentials ?? null, same: "What the account is read with", testid: "aws-kill", keyName: () => `${account.name} kill switch key`, keyReach: "No conversation gets it." });
  const rest = el("div", { className: "atab-stack" }, grid(fields), needs(options), field(label, keep, "aws-kill-keep", words)), sync = () => { rest.hidden = !on.input.checked; };
  on.input.checked = Boolean(kill);
  on.input.addEventListener("change", sync);
  sync();
  return {
    element: el("fieldset", { className: "aws-fieldset" }, el("legend", {}, "Kill switch"), on.row, rest),
    /** An account without a switch has nothing about it in the settings. */
    async read() {
      if (!on.input.checked) return undefined;
      const names = keptIn(keep, label);
      return { credentials: await read(), keep: names };
    },
  };
}

// ---- the box ----

const title = el("h2", { id: "awsKillTitle", dir: "auto" }), about = el("p"), body = el("div", { className: "aws-kill-body", testid: "aws-kill-body" });
const typed = input("text", { autocomplete: "off", dir: "auto" }), confirm = field("", typed, "aws-kill-confirm");
const use = el("button", { type: "submit", className: "primary destructive", testid: "aws-kill-use" }), again = makeButton("Look again", "aws-kill-again", () => void look(), "ghost");
const form = el("form", { className: "dialog-card aws-kill-card" }, el("div", { className: "dialog-heading", attrs: { tabindex: "-1", autofocus: "" } }, el("span", { className: "eyebrow" }, "Kill switch"), title, about), body, confirm, el("div", { className: "dialog-actions" }, makeButton("Close", "aws-kill-close", () => box.close(), "ghost"), again, use));
const box = el("dialog", { testid: "aws-kill-box", attrs: { "aria-labelledby": "awsKillTitle" } }, form);
document.querySelector("#awsCosts").append(box);

/** The account whose switch the box is about: what would go (`preview`), why that is not known (`problem`), and whether it shows how the switch goes instead. */
let shown = null;

const targetsIn = (targets) => el("ul", { className: "aws-targets" }, targets.map(({ name, detail, kept, error }) => el("li", {}, el("strong", { dir: "auto" }, name), el("small", {}, error ?? kept ?? detail))));
const line = (state, ...words) => el("p", { className: "aws-state" }, stateIcon(state), el("span", {}, words));
const howMany = ({ total, gone }, { one, done }) => `${gone.length} of ${count(total, one)} ${done}`;

/** Who and what would go, and what keeps the switch from working. */
function previewParts({ preview, problem }, { last }, words) {
  const { one, act, besides } = words;
  if (problem) return [line("critical", problem)];
  if (!preview) return [el("p", { className: "aws-note" }, "Looking what would go…")];
  const { targets, strangers, missing } = preview, goes = targets.filter(({ kept }) => kept === null), stays = targets.filter(({ kept }) => kept !== null);
  return [
    missing.length > 0 && line("critical", `What it gets in with may not do all of this, so something will be left: ${missing.join(", ")}`), strangers.length > 0 && line("warning", `On the list of those that stay, but found nowhere: ${strangers.join(", ")}`),
    el("h3", {}, goes.length ? `${act} ${count(goes.length, one)}` : `There is no ${one} to ${act.toLowerCase()}`), goes.length > 0 && targetsIn(goes), stays.length > 0 && el("details", { className: "aws-policy" }, el("summary", { testid: "aws-kill-stays" }, `${count(stays.length, one)} ${stays.length === 1 ? "stays" : "stay"}`), targetsIn(stays)),
    el("p", { className: "aws-note" }, besides), last && el("p", { className: "aws-note" }, `Used last on ${timestamp(last.at)}: ${howMany(last, words)}.`),
  ].filter(Boolean);
}

/** How far the switch is, or how it ended. One that has no end and does not go on was cut off. */
function progressParts({ going, last }, words) {
  // What is known can still be about the time before.
  if (going && last?.endedAt !== null) return [line("info", "It begins…")];
  const { gone, left, error, endedAt } = last, sum = howMany(last, words);
  return [
    going ? line("info", `${sum} so far. You can close this, and it goes on.`) : endedAt === null ? line("warning", `It was cut off, as by a restart: ${sum}. Look again, and use it once more.`) : line(left.length || error ? "critical" : "good", `${sum}.`),
    error && el("p", {}, `It ended early: ${error}`), left.length > 0 && el("h3", {}, "Still there"), left.length > 0 && targetsIn(left),
    gone.length > 0 && el("details", { className: "aws-policy" }, el("summary", { testid: "aws-kill-gone" }, "What is gone"), targetsIn(gone)),
  ].filter(Boolean);
}

/** The box follows what the page reads. */
export function drawKill() {
  if (!box.open) return;
  const { ctx, id, preview, isUsed } = shown, account = ctx.costs()?.accounts.find((item) => item.id === id);
  // Somebody else can have taken the account, its switch or all of the costs away meanwhile.
  if (!account?.kill) { box.close(); return; }
  const words = KILLS[serviceOf(account)], goes = preview?.targets.filter(({ kept }) => kept === null) ?? [];
  title.textContent = account.name;
  about.textContent = [account.awsId && words.where(account), words.about].filter(Boolean).join(". ");
  refill(body, isUsed ? progressParts(account.kill, words) : previewParts(shown, account.kill, words));
  confirm.firstElementChild.textContent = `Type “${account.name}” to confirm`;
  use.textContent = `${words.act} ${count(goes.length, words.one)}`;
  confirm.hidden = use.hidden = isUsed || !goes.length;
  use.disabled = typed.value.trim() !== account.name;
  again.hidden = isUsed ? account.kill.going : !shown.problem;
}
typed.addEventListener("input", drawKill);

/** Has the machine find out who and what would go. */
async function look() {
  const mine = Object.assign(shown, { preview: null, problem: "", isUsed: false });
  drawKill();
  try { mine.preview = await mine.ctx.command("kill-preview", { account: mine.id }); } catch (error) { mine.problem = whyNot(error); }
  if (mine === shown) drawKill();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  use.disabled = true;
  const mine = shown, begun = await mine.ctx.ask("kill", { account: mine.id, confirm: typed.value.trim() });
  if (begun) { mine.isUsed = true; typed.value = ""; }
  if (mine === shown) drawKill();
});

/** What opens the kill switch of an account, where it has one and this person may use it. */
export function killButton(ctx, id, className = "ghost compact danger") {
  const { kill } = ctx.costs().accounts.find((account) => account.id === id);
  return kill && makeButton(kill.going ? "Kill switch at work…" : "Kill switch…", "aws-kill", () => {
    shown = { ctx, id, preview: null, problem: "", isUsed: ctx.costs().accounts.find((account) => account.id === id).kill.going };
    typed.value = "";
    box.showModal();
    if (shown.isUsed) drawKill(); else void look();
  }, className);
}
