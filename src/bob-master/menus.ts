// The commands in the menus of an app, as the Mac lists them: "File → Print…". Bob reads all of them at once, without opening a menu.

const plain = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? text.trim();
// The most letters of them that go with a decision. A large app has several hundred commands.
const most = 6_000;

// What a planning model is told about them. Left to look into one menu after the other, it opened the same ones again and again in an app nobody had told it
// about: one of five made-up jobs got done, and four of them with every command before it.
export const withCommands = " The commands in the menus of the app follow the controls, one menu a line. {\"kind\":\"command\",\"value\":\"File → Print…\"} carries one out at once: " +
  "\"value\" is the menu and the command, exactly as they stand there. The app may call what the goal asks for by another name. Use inspectMenu only for " +
  "what is not in those lines, such as a recent document or a window.";

// A line for each menu: "File: New; Open…; Export → PDF…". The commands of a menu inside a menu go first where not all of them have room.
export function menuLines(commands: string[]) {
  let room = most;
  const kept = new Set([...commands].sort((a, b) => a.split(" → ").length - b.split(" → ").length).filter(path => (room -= path.length) >= 0)), inMenu = new Map<string, string[]>();
  for (const path of commands.filter(path => kept.has(path))) {
    const at = path.indexOf(" → "), menu = path.slice(0, at);
    inMenu.set(menu, [...(inMenu.get(menu) ?? []), path.slice(at + 3)]);
  }
  return [...inMenu].map(([menu, names]) => menu + ": " + names.join("; "));
}

// What a command says of the marked entries changes with them: "New Folder with Selection (5 Items)", "New Folder with “Plan.pdf”", "Compress 2 Items".
const marked = /["“][^"”]*["”]|\(?\b\d+ \p{L}+\)?|\b(?:selection|selected items?|items?)\b/giu;

// The command a planning model names: by its whole path, or by its own name where only one goes by it.
export function commandIn(name: string, commands: string[] = []) {
  const path = (text: string) => text.replace(/^([^:→>]+):\s+/, "$1 → ").split(/\s*(?:→|->|>)\s*/).map(plain).join(" → "), said = path(name);
  const same = commands.filter(command => path(command) === said), found = same.length ? same : commands.filter(command => path(command).endsWith(" → " + said));
  if (same.length || found.length === 1) return found[0];
  const lasting = (text: string) => path(text.replace(marked, " ")), kept = lasting(name);
  const alike = found.length || !/[\p{L}\p{N}]$/u.test(kept) ? [] : commands.filter(command => lasting(command) === kept || lasting(command).endsWith(" → " + kept));
  // Finder has "Compress" and "Compress 5 Items", and the second one is what "Compress 4 Items" was.
  const telling = alike.filter(command => lasting(command) !== path(command)), [one, ...others] = new Set(telling.length ? telling : alike);
  return others.length ? undefined : one;
}
