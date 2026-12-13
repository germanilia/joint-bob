import type { ProviderProfile } from "../../provider-profiles/store.js";
import { currentRuntime } from "../../account-runtime.js";
import { installManagedCodex, managedCodexInstalled } from "../../codex-install.js";
import { startCodex } from "./process.js";

type LoginStatus = { state: "waiting" | "complete" | "failed" | "cancelled"; message: string; url?: string; userCode?: string };
type Login = {
  owner: string;
  profile?: ProviderProfile;
  status: LoginStatus;
  server?: Awaited<ReturnType<typeof startCodex>>;
  id?: string;
  earlyCompletion?: { loginId: string | null; success: boolean };
  timer?: NodeJS.Timeout;
  stopping?: Promise<void>;
};

export class CodexLoginError extends Error {
  constructor(readonly status: 400 | 409 | 502, message: string) { super(message); }
}

function deviceAuthorization(value: unknown) {
  const response = value as { type?: string; loginId?: string; verificationUrl?: string; userCode?: string };
  const url = typeof response?.verificationUrl === "string" ? URL.parse(response.verificationUrl) : null;
  if (response?.type !== "chatgptDeviceCode" || typeof response.loginId !== "string" || !response.loginId
    || !url || url.origin !== "https://auth.openai.com" || url.pathname !== "/codex/device" || url.username || url.password || url.search || url.hash
    || typeof response.userCode !== "string" || !/^[A-Z0-9-]{4,24}$/i.test(response.userCode)) {
    throw new CodexLoginError(502, "Codex did not return a recognized OpenAI device sign-in prompt.");
  }
  return { id: response.loginId, url: url.href, userCode: response.userCode };
}

class CodexLogins {
  private readonly active = new Map<string, Login>();

  private key(profile?: ProviderProfile) {
    return profile ? `profile:${profile.id}` : currentRuntime().key;
  }

  status(owner: string, profile?: ProviderProfile) {
    const login = this.active.get(this.key(profile));
    return login?.owner === owner ? { ...login.status } : null;
  }

  busy(profile?: ProviderProfile) {
    const login = this.active.get(this.key(profile));
    return login?.status.state === "waiting" || Boolean(login?.stopping);
  }

  async start(owner: string, profile?: ProviderProfile): Promise<LoginStatus> {
    if (this.busy(profile)) throw new CodexLoginError(409, "A Codex sign-in is already in progress on this node.");
    const installed = managedCodexInstalled();
    const login: Login = { owner, profile, status: { state: "waiting", message: installed ? "Starting OpenAI device sign-in…" : "Installing Codex on this node…" } };
    this.active.set(this.key(profile), login);
    if (installed) return this.begin(login).catch((error: unknown) => {
      if (login.status.state === "waiting") login.status = { state: "failed", message: "Could not start the managed Codex app server on this node." };
      throw error;
    });
    void this.installAndBegin(login);
    return { ...login.status };
  }

  private async installAndBegin(login: Login) {
    try { await installManagedCodex(); }
    catch {
      if (login.status.state === "waiting") login.status = { state: "failed", message: "Could not install Joint Bob’s managed Codex. Check Settings → Updates and try again." };
      return;
    }
    if (login.status.state !== "waiting") return;
    login.status = { state: "waiting", message: "Starting OpenAI device sign-in…" };
    try { await this.begin(login); }
    catch (error) {
      login.status = { state: "failed", message: error instanceof CodexLoginError ? error.message : "Could not start the managed Codex app server on this node." };
    }
  }

  private async begin(login: Login): Promise<LoginStatus> {
    const server = await startCodex(currentRuntime().home, process.env, (method, raw) => {
      if (method !== "account/login/completed" || login.status.state !== "waiting") return;
      const completion = raw as { loginId: string | null; success: boolean };
      if (!login.id) login.earlyCompletion = completion;
      else if (completion.loginId === login.id) void this.finish(login, completion.success);
    }, undefined, login.profile);
    login.server = server;
    if (login.status.state !== "waiting") {
      await this.stop(login);
      return { ...login.status };
    }
    void server.closed.then(() => {
      clearTimeout(login.timer);
      if (login.status.state === "waiting") login.status = { state: "failed", message: "Codex closed before confirming sign-in. Try again." };
    });
    try {
      await server.initialize();
      if (login.status.state !== "waiting") return { ...login.status };
      const result = deviceAuthorization(await server.request("account/login/start", { type: "chatgptDeviceCode" }));
      if (login.status.state !== "waiting") return { ...login.status };
      login.id = result.id;
      login.status = { state: "waiting", message: "Open OpenAI and enter this code to authorize Codex on this node.", url: result.url, userCode: result.userCode };
      login.timer = setTimeout(() => {
        if (login.status.state !== "waiting") return;
        login.status = { state: "failed", message: "The OpenAI device code expired. Start sign-in again." };
        void this.stop(login);
      }, 15 * 60_000);
      login.timer.unref();
      if (login.earlyCompletion?.loginId === login.id) await this.finish(login, login.earlyCompletion.success);
      return { ...login.status };
    } catch (error) {
      if (login.status.state === "cancelled") return { ...login.status };
      login.status = { state: "failed", message: "Could not start device sign-in. Check that OpenAI device authorization is enabled for your account, then try again." };
      await this.stop(login);
      throw error instanceof CodexLoginError ? error : new CodexLoginError(502, login.status.message);
    }
  }

  private async finish(login: Login, success: boolean) {
    try {
      if (success) {
        const { account } = await login.server!.request<{ account: { type: string } | null }>("account/read", { refreshToken: false });
        success = account?.type === "chatgpt";
      }
    } catch { success = false; }
    if (login.status.state !== "waiting") return;
    login.status = success
      ? { state: "complete", message: "OpenAI Codex is signed in on this node." }
      : { state: "failed", message: "Codex did not confirm a ChatGPT sign-in. Start again." };
    await this.stop(login);
  }

  async cancel(owner: string, profile?: ProviderProfile) {
    const login = this.active.get(this.key(profile));
    if (!login || login.owner !== owner || login.status.state !== "waiting") throw new CodexLoginError(409, "No Codex sign-in is waiting on this node.");
    login.status = { state: "cancelled", message: "OpenAI Codex sign-in cancelled." };
    try { if (login.id) await login.server!.request("account/login/cancel", { loginId: login.id }); }
    finally { await this.stop(login); }
    return { ...login.status };
  }

  private async stop(login: Login) {
    clearTimeout(login.timer);
    if (!login.server) return;
    login.stopping ??= login.server.stop().then(
      () => { login.stopping = undefined; },
      () => { login.status = { state: "failed", message: "Could not stop Codex sign-in on this node. Restart Joint Bob before trying again." }; },
    );
    await login.stopping;
  }
}

export const codexLogins = new CodexLogins();
