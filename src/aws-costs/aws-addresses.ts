// The public addresses that are AWS's own, from the list AWS publishes. A machine or a container there gets another one each
// time it starts, so that alone says nothing about it. The same credentials outside of AWS say a lot.
import { BlockList, isIPv6 } from "node:net";
import { DAY_MS } from "./days.js";

interface Published { prefixes: Array<{ ip_prefix: string }>; ipv6_prefixes: Array<{ ipv6_prefix: string }> }
let known: { at: number; addresses: BlockList } | undefined;

/** Reads the list, once a day at most. Without it a new address of a machine is told like any other. */
export async function loadAwsAddresses(now: number): Promise<void> {
  if (known && now - known.at < DAY_MS) return;
  try {
    const response = await fetch(new URL("/ip-ranges.json", process.env.AWS_ENDPOINT_URL ?? "https://ip-ranges.amazonaws.com"), { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`it answered ${response.status}`);
    const { prefixes, ipv6_prefixes } = await response.json() as Published, addresses = new BlockList();
    // A range is listed again for each service in it.
    for (const range of new Set([...prefixes.map((item) => item.ip_prefix), ...ipv6_prefixes.map((item) => item.ipv6_prefix)])) {
      const [network, length] = range.split("/");
      addresses.addSubnet(network, Number(length), isIPv6(network) ? "ipv6" : "ipv4");
    }
    known = { at: now, addresses };
  } catch (error) { console.warn("The list of AWS's addresses could not be read", error); }
}

export const isAwsAddress = (address: string): boolean => known?.addresses.check(address, isIPv6(address) ? "ipv6" : "ipv4") ?? false;
