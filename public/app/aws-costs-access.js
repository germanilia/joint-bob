// How one gets into an account of a project's Control panel: everything there is to choose from, the fields for it, the
// permissions it takes, and a test of it. An AWS account is read with an access key, with a role or with what the machine
// itself has, and an organization of OpenAI with one of its admin keys.
import { actions, grid, hint, part } from "./aws-costs-fields.js";
import { el, SERVICE_NAMES, serviceOf, sourceName, stateIcon, whyNot } from "./aws-costs-format.js";
import { field, input, select } from "./automation-trigger.js";
import { copyText, makeButton } from "./relay-ui.js";

// ---- what there is to get in with ----

/** The same credentials have the same key, however they were written down. */
export const keyOf = ({ kind, accountId, name }) => [kind, accountId ?? name].join(" ");
/** What a role is taken with, and otherwise the credentials themselves. */
export const baseOf = (credentials) => credentials.base ?? credentials;

/** Everything there is to get into the accounts of a service with: what it is called, what it is, how the settings have it, whether it is meant for this project, and whether it is attached to it or its workspace. A cluster can share a key with many projects, so what is attached comes first. A machine with an earlier version knows no keys of OpenAI. */
export function waysIn({ secrets, openAiKeys = [], profiles, machineCredentials }, { name }, service) {
  const inSecrets = (accounts, what) => accounts.map(({ id, label, ofProject, attached }) => [label, what, { kind: "account", accountId: id }, ofProject, attached]);
  const ways = service === "openai" ? inSecrets(openAiKeys, "admin key in Secrets") : [
    ...inSecrets(secrets, "access key in Secrets"),
    ...profiles.map((profile) => [profile, "AWS CLI profile", { kind: "profile", name: profile }, false, false]),
    ...(machineCredentials ? [[`Role of ${name}`, "the IAM role it has when it is an EC2 instance", { kind: "instance-role" }, false, false]] : []),
  ];
  return ways.map(([title, what, credentials, ofProject, attached]) => ({ key: keyOf(credentials), title, what, credentials, ofProject, attached })).sort((left, right) => right.attached - left.attached || right.ofProject - left.ofProject);
}
export const wayWords = ({ title, what }) => `${title} (${what})`;

const wayOf = (ctx, account) => waysIn(ctx.options(), ctx.machine(), serviceOf(account)).find(({ key }) => key === keyOf(baseOf(account.credentials)));
/** Whether the machine has what an account gets in with, for this person to choose. */
export const isHere = (ctx, account) => Boolean(wayOf(ctx, account));

export const ROLE_LIKE = "arn:aws:iam::111122223333:role/joint-bob";
const ROLE = /^arn:aws[\w-]*:iam::(\d{12}):role\/(?:[^\s/]+\/)*([^\s/]+)$/;
export function roleName(arn) {
  const found = ROLE.exec(arn);
  if (!found) throw new Error(`“${arn}” is not an IAM role. One looks like ${ROLE_LIKE}`);
  return `${found[2]} in ${found[1]}`;
}

/** What an account has that this person cannot choose: a key that was deleted or is somebody else's, or what is the machine's own. */
const awayWords = (service, { kind }) => kind !== "account" ? "an access of the machine itself" : `an ${service === "openai" ? "admin" : "access"} key that is not available here`;
/** What an account gets in with. */
export function credentialWords(ctx, account) {
  const { credentials } = account, way = wayOf(ctx, account), words = way ? wayWords(way) : awayWords(serviceOf(account), baseOf(credentials));
  return credentials.kind === "role" ? `Role ${roleName(credentials.roleArn)}, taken with ${words}` : words;
}

// ---- the permissions it takes ----

export function policyPart(policy, testid, title, words) {
  const text = JSON.stringify(policy, null, 2);
  return el("details", { className: "aws-policy" }, el("summary", { testid }, title), hint(words), el("pre", {}, text), makeButton("Copy the policy", `${testid}-copy`, () => copyText(text, "Policy copied")));
}
export const readingPolicy = ({ policy }) => policyPart(policy, "aws-policy", "The permissions this needs in AWS", "An IAM policy for the user or the role. It only reads: costs, activity, and what runs. Parts you leave out are marked on the page and the rest still works.");
export const instantPolicy = ({ instantPolicy: policy }) => policyPart(policy, "aws-instant-policy", "The permissions “within seconds” needs as well", "A second IAM policy for the user or the role. It can only make, use and delete what is named joint-bob-events-….");

const ADMIN_KEYS = "https://platform.openai.com/settings/organization/admin-keys";
/** Where an admin key comes from, and what it reads. */
export const adminKeyHint = () => hint("An owner of the organization makes an admin key at ", el("a", { href: ADMIN_KEYS, target: "_blank", rel: "noopener" }, "platform.openai.com"), ". It reads the costs, the API keys and the audit log of the whole organization, and the key of one project does not.");

// ---- the fields for it ----

/** That something needs no credentials of its own. */
const SAME = "", NEW_KEY = "new";

/** The choice among the ways in. `now` is what there is, null for nothing yet: where this person cannot choose that, it can be kept. `first` and `last` are choices of another kind, for which `chosen()` answers null, and `isTaken` leaves out what is in use already. */
function wayChoice(ctx, service, { now = null, first = [], last = [], isTaken = () => false }) {
  const control = select(), kept = now && baseOf(now);
  let ways = [];
  function offer(wanted = control.value) {
    const offered = waysIn(ctx.options(), ctx.machine(), service).filter((way) => !isTaken(way));
    ways = kept && !offered.some(({ key }) => key === keyOf(kept)) ? [{ key: keyOf(kept), credentials: kept }, ...offered] : offered;
    control.replaceChildren(...[...first, ...ways.map((way) => [way.key, way.title ? wayWords(way) : "Keep what it has now"]), ...last].map(([value, label]) => new Option(label, value)));
    control.value = wanted;
    if (control.selectedIndex < 0) control.selectedIndex = 0;
  }
  offer(kept ? keyOf(kept) : null);
  return { control, offer, chosen: () => ways.find(({ key }) => key === control.value)?.credentials ?? null };
}

/** An access key, a profile or the machine's role, and an IAM role that is taken with it. */
function awsFields(ctx, { now, same, testid }) {
  const { roleArn = "", externalId = "" } = now ?? {}, { control, chosen } = wayChoice(ctx, "aws", { now, first: same ? [[SAME, same]] : [] });
  const role = input("text", { maxLength: 600, value: roleArn, placeholder: ROLE_LIKE }), external = input("text", { maxLength: 1024, value: externalId });
  const ofRole = [field("And take this role", role, `${testid}-role-arn`, "Empty means none."), field("External ID", external, `${testid}-role-external`, "Only if the role asks for one.")];
  const sync = () => { for (const one of ofRole) one.hidden = control.value === SAME; };
  control.addEventListener("change", sync);
  sync();
  return {
    fields: [field("Get in with", control, `${testid}-credentials`), ...ofRole],
    read() {
      const base = chosen(), arn = role.value.trim();
      if (!base || !arn) return base;
      roleName(arn);
      return { kind: "role", roleArn: arn, externalId: external.value.trim(), base };
    },
  };
}

/** An admin key that is in Secrets, or a new one. `keyName()` is what a new one is called in Secrets, where it goes once it was tried, and `keyReach` says who gets it there. */
function openAiFields(ctx, { now, same, testid, keyName, keyReach = "No conversation gets it unless you ask Bob about this account.", isTaken }) {
  const { control, offer, chosen } = wayChoice(ctx, "openai", { now, first: same ? [[SAME, same]] : [], last: [[NEW_KEY, "A new admin key…"]], isTaken });
  const key = input("password", { autocomplete: "off", placeholder: "sk-admin-…" }), choice = field("Get in with", control, `${testid}-credentials`), typed = field("Admin key", key, `${testid}-key`, `Kept in Secrets on ${ctx.machine().name}. ${keyReach}`);
  const sync = () => { typed.hidden = control.value !== NEW_KEY; choice.hidden = control.length < 2; };
  control.addEventListener("change", sync);
  sync();
  return {
    fields: [choice, typed],
    offer() { offer(); sync(); },
    async read() {
      if (control.value !== NEW_KEY) return chosen();
      let saved;
      try { saved = await ctx.command("save-key", { label: keyName().slice(0, 64), key: key.value.trim() }); } catch (error) { throw new Error(whyNot(error)); }
      const credentials = { kind: "account", accountId: saved.accountId };
      key.value = "";
      await ctx.loadOptions();
      offer(keyOf(credentials));
      sync();
      return credentials;
    },
  };
}

/** The fields with which somebody says what gets into an account of a service. `now` is what gets in, null for nothing of its own yet, and `same` what it is called to go on without: `read()` answers null then. `read()` throws what is missing. */
export const accessFields = (ctx, service, options) => (service === "openai" ? openAiFields : awsFields)(ctx, options);

// ---- the part of an account's editor ----

const BEHIND = { aws: ({ id, arn }) => `AWS account ${id}, as ${arn}`, openai: ({ id, arn }) => `The organization ${arn === id ? id : `${arn} (${id})`}` };
function accessResults({ account, region, sources }, service) {
  return [el("p", { className: "aws-state" }, stateIcon("good"), BEHIND[service](account)),
    el("ul", { className: "aws-checks" }, Object.entries(sources).map(([source, error]) => el("li", {}, stateIcon(error ? "critical" : "good"), el("span", {}, sourceName({ service }, source), error && el("small", {}, error))))),
    ...(region ? [hint(`Resources, usage and activity were tried in ${region}.`)] : [])];
}

/** `asked()` says what a test of the access has to try: a region chosen by hand, and whether the bill is read. */
export function accessPart(ctx, account, asked) {
  const service = serviceOf(account), { fields, read } = accessFields(ctx, service, { now: account.credentials, testid: "aws", keyName: () => `${account.name} admin key` });
  const results = el("div", { className: "aws-access", attrs: { role: "status" }, testid: "aws-access" });
  const test = makeButton("Test access", "aws-test-access", async () => {
    test.disabled = true;
    results.replaceChildren(hint(`Asking ${SERVICE_NAMES[service]}…`));
    try {
      const answer = await ctx.ask("test-access", { service: account.service, credentials: await read(), ...asked() });
      results.replaceChildren(...(answer ? accessResults(answer, service) : []));
    } catch (error) { results.replaceChildren(hint(error.message)); }
    test.disabled = false;
  });
  return { element: part(`${SERVICE_NAMES[service]} access`, grid(fields), actions(test), results, service === "openai" ? adminKeyHint() : readingPolicy(ctx.options())), read };
}
