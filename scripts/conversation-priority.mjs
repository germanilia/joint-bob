import { existsSync } from "node:fs";

const TASKPOLICY = "/usr/sbin/taskpolicy";
const IONICE = ["/usr/bin/ionice", "/bin/ionice"];
const NICE = ["/usr/bin/nice", "/bin/nice"];

/**
 * The command and arguments that run `command` below the app: it and everything it starts get less of the CPU and the disk
 * than Joint Bob itself, so a conversation can use a busy machine but cannot take it from the app.
 *
 * On 2026-12-12 an agent copied the whole data folder (`cp -cR ~/.joint-bob`, about 3 million files) to test with. The copy
 * already ran at nice 19, but on macOS nice governs neither the disk nor the system services that react to new files
 * (fseventsd, Spotlight, malware scanning); the Mac's load reached about 100 and pages waited seconds. macOS's own class for
 * such work does: the utility QoS clamp lowers CPU priority (20 instead of 31) and puts disk reads and writes behind the
 * app's. `taskpolicy` sets it, every process the command starts inherits it, and it replaces itself with the command, so
 * the process id callers hold and signal is the command's. On Linux the disk priority is the lowest best-effort one (and
 * `-t`: a kernel that refuses it still runs the command); `nice` lowers the CPU priority where the caller asks.
 */
export function belowTheApp(command, args, options = {}) {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  if (platform === "darwin") return exists(TASKPOLICY) ? { command: TASKPOLICY, args: ["-c", "utility", command, ...args] } : { command, args };
  if (platform !== "linux") return { command, args };
  let wrapped = { command, args };
  const ionice = IONICE.find(candidate => exists(candidate));
  if (ionice) wrapped = { command: ionice, args: ["-c", "2", "-n", "7", "-t", wrapped.command, ...wrapped.args] };
  const nice = options.nice ? NICE.find(candidate => exists(candidate)) : undefined;
  if (nice) wrapped = { command: nice, args: ["-n", String(options.nice), wrapped.command, ...wrapped.args] };
  return wrapped;
}
