import type { ChildProcess } from "node:child_process";
import { UpdateRefusalError } from "../updater.js";

function stopFailure(label: string): UpdateRefusalError {
  return new UpdateRefusalError(`${label} did not stop within 60 seconds. Update refused; recovery records retained. Verify tools have stopped before restarting the service.`);
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    // macOS answers EPERM, not ESRCH, when every process left in the group is
    // a zombie, such as a leader that just exited and is not reaped yet.
    if (code === "EPERM" && process.platform === "darwin") return false;
    throw error;
  }
}

export async function stopProcessGroup(child: ChildProcess, label: string): Promise<void> {
  // A process in an AgentCore microVM has no local pid or group; its link stops it.
  const remote = (child as ChildProcess & { remote?: { stop(): Promise<void> } }).remote;
  if (remote) { await remote.stop(); return; }
  if (!child.pid || process.platform === "win32") {
    throw new UpdateRefusalError(`Cannot verify ${label} process group shutdown on this platform`);
  }
  const exited = (): boolean => child.exitCode !== null || child.signalCode !== null;
  if (exited() && !signalGroup(child.pid, 0)) return;
  signalGroup(child.pid, "SIGTERM");
  const started = Date.now();
  let escalated = false;
  while (!exited() || signalGroup(child.pid, 0)) {
    const elapsed = Date.now() - started;
    if (elapsed >= 60_000) throw stopFailure(label);
    if (!escalated && elapsed >= 10_000) {
      signalGroup(child.pid, "SIGKILL");
      escalated = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
