// Moves the costs of a project to another machine: what was set up goes there, and the machine that read them until now stops.
import { isHere } from "./aws-costs-access.js";
import { toast } from "./shell.js";

/** Where something is told on the next machine. The ntfy servers and the Telegram groups of a machine are its own. */
function channelsThere({ ntfy: servers, telegram: groups }, { ntfy, telegram, ...others }) {
  const hasServer = servers.some(({ id }) => id === ntfy?.serviceId), hasGroup = groups.some(({ teamId, chatId }) => teamId === telegram?.teamId && chatId === telegram.chatId);
  return { ...others, ntfy: hasServer ? ntfy : null, telegram: hasGroup ? telegram : null };
}

/** The accounts of a machine that is about to stop. One that it cannot read any more gets the access of the next machine, if that is here too, so that what was made for it in AWS can be deleted. */
function lastAccess(from, moved) {
  const { accounts, settings } = from.costs();
  return settings.accounts.map((account) => {
    const { check } = accounts.find(({ id }) => id === account.id), next = { ...account, credentials: moved.find(({ id }) => id === account.id).credentials };
    return check?.error && isHere(from, next) ? next : account;
  });
}

/** Whether the next machine has what the kill switch of an account gets in with. Without anything of its own it goes wherever the account goes. */
const killMoves = (ctx, { kill, ...account }) => !kill?.credentials || isHere(ctx, { ...account, credentials: kill.credentials });

/** `from` and `ctx` are what the views of the two machines share, and `put(costs)` are the accounts with what they get in with on the next one. Answers whether they moved. */
export async function moveHere(ctx, from, put) {
  if (!await from.loadOptions()) return false;
  const { settings } = from.costs(), all = put(from.costs()), left = all.filter((account) => !killMoves(ctx, account)), accounts = all.map((account) => left.includes(account) ? { ...account, kill: undefined } : account), told = (item) => ({ ...item, channels: channelsThere(ctx.options(), item.channels) }), rules = settings.rules.map(told), reports = settings.reports.map(told);
  // It stops first: a trail that it made would pass for one that stays, and the next machine would make none.
  if (!await from.save(() => ({ enabled: false, accounts: lastAccess(from, accounts) }))) return false;
  if (!await ctx.save(() => ({ ...settings, enabled: true, accounts, rules, reports }))) {
    await from.save(() => ({ enabled: settings.enabled }));
    return false;
  }
  await from.remove();
  if (left.length) toast(`${ctx.machine().name} does not have what the kill switch of ${new Intl.ListFormat("en").format(left.map(({ name }) => name))} gets in with, so it is off. Set it up again in the settings.`, 12_000, "warning");
  if (JSON.stringify([rules, reports]) !== JSON.stringify([settings.rules, settings.reports])) toast(`${ctx.machine().name} has other ntfy servers and Telegram groups. Choose again where your alerts and reports go.`, 12_000, "warning");
  return true;
}
