import { api } from "./api.js";

const endpoint = "/api/harnesses/codex/login";

export function codexLoginControls(onComplete) {
  let ready;
  const root = document.createElement("fieldset"); root.className = "phase-settings";
  const legend = document.createElement("legend"); legend.textContent = "ChatGPT sign-in on this execution node";
  const hint = document.createElement("p"); hint.className = "hint";
  hint.textContent = "Sign in here for the native OpenAI Codex engine. Your Pi connections stay separate. Joint Bob installs and updates Codex on this node. This sign-in is for the machine. Use a named profile below for pools and assignments. OpenAI may require device authorization in your ChatGPT security settings.";
  const status = document.createElement("output"); status.setAttribute("aria-live", "polite"); status.dataset.testid = "codex-login-status";
  const start = button("Sign in with ChatGPT", "codex-login-start");
  const cancel = button("Cancel sign-in", "codex-login-cancel");
  const approval = document.createElement("p");
  const code = document.createElement("code"); code.dataset.testid = "codex-login-code";
  const link = document.createElement("a"); link.textContent = "Open OpenAI device authorization";
  link.target = "_blank"; link.rel = "noopener noreferrer"; link.dataset.testid = "codex-login-url";
  approval.append(link, " and enter ", code, ".");
  root.append(legend, hint, status, start, approval, cancel);
  let current = null, busy = false, notified = false, timer;

  function render(login) {
    current = login;
    const waiting = login?.state === "waiting";
    status.textContent = login?.message || (ready === undefined ? "Checking Codex on this node…" : ready ? "OpenAI Codex is signed in on this node." : "Sign in with ChatGPT to use Codex on this node.");
    start.disabled = busy || waiting;
    start.textContent = ready ? "Sign in again with ChatGPT" : "Sign in with ChatGPT";
    cancel.hidden = !waiting; cancel.disabled = busy;
    approval.hidden = !waiting || !login?.url || !login?.userCode;
    code.textContent = approval.hidden ? "" : login.userCode;
    if (approval.hidden) link.removeAttribute("href"); else link.href = login.url;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (root.isConnected && root.closest("dialog")?.open) void refresh(); }, 1_000);
  }

  async function update(login) {
    render(login);
    if (login?.state === "waiting") schedule();
    if (login?.state === "complete" && !notified) {
      notified = true; ready = true; render(login);
      await onComplete();
    }
  }

  async function refresh() {
    try {
      const result = await api(endpoint);
      ready = result.ready;
      await update(result.login);
    }
    catch (error) { status.textContent = `Could not check Codex sign-in: ${error.message}`; }
  }

  async function action(method) {
    clearTimeout(timer); busy = true; render(current);
    try {
      const { login } = await api(endpoint, { method, ...(method === "POST" ? { body: "{}" } : {}) });
      if (method === "POST") notified = false;
      busy = false;
      await update(login);
    } catch (error) {
      busy = false; render(current); status.textContent = error.message;
      if (current?.state === "waiting") schedule();
    }
  }

  start.addEventListener("click", () => void action("POST"));
  cancel.addEventListener("click", () => void action("DELETE"));
  render(null); void refresh();
  return root;
}

function button(text, id) {
  const result = document.createElement("button"); result.type = "button"; result.className = "ghost"; result.textContent = text; result.dataset.testid = id;
  return result;
}
