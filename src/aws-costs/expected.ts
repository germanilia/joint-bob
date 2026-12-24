// Who and from where is expected in an account, as a person lists it: names of users and roles, addresses, and ranges of
// addresses such as an office's or a VPN's. What they do is learned, but it is no sign of anything.
import { BlockList, isIP } from "node:net";
import type { TrailEvent } from "./trail.js";

const versionOf = (address: string): "ipv4" | "ipv6" => isIP(address) === 6 ? "ipv6" : "ipv4";

function add(list: BlockList, entry: string): void {
  const [address, bits] = entry.split("/");
  if (bits === undefined) list.addAddress(address, versionOf(address));
  else list.addSubnet(address, Number(bits), versionOf(address));
}

/** False for a range of addresses that is none, such as 203.0.113.0/40. Any other text is a name. */
export function isNameOrAddress(entry: string): boolean {
  if (!isIP(entry.split("/")[0])) return true;
  try { add(new BlockList(), entry); return true; } catch { return false; }
}

/** Tells whether an event is by someone, or from an address, that is expected. */
export function expectedIn(entries: string[]): (event: TrailEvent) => boolean {
  const addresses = new BlockList(), isAddress = (entry: string) => isIP(entry.split("/")[0]) > 0, names = new Set(entries.filter((entry) => !isAddress(entry)).map((name) => name.toLowerCase()));
  for (const entry of entries) if (isAddress(entry)) add(addresses, entry);
  return ({ actor, from }) => [actor, ...actor.split(" / ")].some((name) => names.has(name.toLowerCase())) || isIP(from) > 0 && addresses.check(from, versionOf(from));
}
