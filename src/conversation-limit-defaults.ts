import { availableParallelism, totalmem } from "node:os";

/**
 * What one conversation's commands may use on this machine until someone chooses otherwise (Settings > Shell commands): half
 * its cores and half its memory. The limits were off unless set, and on 2026-12-12 the person asked that no single
 * conversation be able to take a machine from everything else. Written once into each node's settings
 * (settings-store.ts), so the supervisor reads them as it reads any chosen limit.
 */
export function defaultConversationLimits(cores = availableParallelism(), memoryBytes = totalmem()): { cpuCores: number; memoryGb: number } {
  return {
    cpuCores: Math.min(1024, Math.max(1, Math.floor(cores / 2))),
    memoryGb: Math.min(4096, Math.max(1, Math.floor(memoryBytes / 2 / 2 ** 30 * 10) / 10)),
  };
}
