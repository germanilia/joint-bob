// Moves a project's AWS costs to another machine: what was set up goes there, and the machine that read them until now stops.
import { baseOf, keyOf, waysIn } from "./aws-costs-accounts.js";
import { toast } from "./shell.js";

/** Where something is told on the next machine. The ntfy servers and the Telegram groups of a machine are its own. */
function channelsThere({ ntfy: servers, telegram: groups }, { ntfy, telegram, ...others }) {
  const hasServer = servers.some(({ id }) => id === ntfy?.serviceId), hasGroup = groups.some(({ teamId, chatId }) => teamId === telegram?.teamId && chatId === telegram.chatId);
  return { ...others, ntfy: hasServer ? ntfy : null, telegram: hasGroup ? telegram : null };
}

/** The accounts of a machine that is about to stop. One that it cannot read any more gets the access of the next machine, if that is here too, so that what was made for it in AWS can be deleted. */
function lastAccess(from, moved) {
  const { accounts, settings } = from.costs(), here = waysIn(from.options(), from.machine()).map(({ key }) => key);
  return settings.accounts.map((account) => {
    const { check } = accounts.find(({ id }) => id === account.id), { credentials } = moved.find(({ id }) => id === account.id);
    return check?.error && here.includes(keyOf(baseOf(credentials))) ? { ...account, credentials } : account;
  });
}

/** `from` and `ctx` are what the views of the two machines share, and `put(costs)` are the accounts with what they get in with on the next one. Answers whether they moved. */
export async function moveHere(ctx, from, put) {
  if (!await from.loadOptions()) return false;
  const { settings } = from.costs(), accounts = put(from.costs()), told = (item) => ({ ...item, channels: channelsThere(ctx.options(), item.channels) }), rules = settings.rules.map(told), reports = settings.reports.map(told);
  // It stops first: a trail that it made would pass for one that stays, and the next machine would make none.
  if (!await from.save(() => ({ enabled: false, accounts: lastAccess(from, accounts) }))) return false;
  if (!await ctx.save(() => ({ ...settings, enabled: true, accounts, rules, reports }))) {
    await from.save(() => ({ enabled: settings.enabled }));
    return false;
  }
  await from.remove();
  if (JSON.stringify([rules, reports]) !== JSON.stringify([settings.rules, settings.reports])) toast(`${ctx.machine().name} has other ntfy servers and Telegram groups. Choose again where your alerts and reports go.`, 12_000, "warning");
  return true;
}
