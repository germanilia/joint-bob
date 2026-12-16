import type { BrowserProfile } from "./browser-types.js";

export const browserRetentionMs = 25 * 60 * 60 * 1000;
export const profileCleanupIntervalMs = 24 * 60 * 60 * 1000;

export interface ProfileCleanupRecord extends BrowserProfile {
  lastUsedAt: string;
  humanLoginAt: string | null;
  hasNonLoopbackSite: boolean;
  shared: boolean;
}

export type ProfileCleanupDecider = (profile: ProfileCleanupRecord) => Promise<boolean>;

export function isLoopbackOrigin(origin: string): boolean {
  const host = URL.parse(origin)?.hostname.toLowerCase().replace(/\.$/, "");
  return !!host && (host === "localhost" || host.endsWith(".localhost") || /^127(?:\.\d+){3}$/.test(host) || host === "[::1]");
}

export function profileCleanupAction(profile: ProfileCleanupRecord, cutoff: number): "delete" | "evaluate" | "keep" {
  if (!profile.hasNonLoopbackSite && profile.sites?.length && profile.sites.every(isLoopbackOrigin)) {
    return Date.parse(profile.createdAt) <= cutoff ? "delete" : "keep";
  }
  return !profile.shared && Date.parse(profile.lastUsedAt) <= cutoff ? "evaluate" : "keep";
}
