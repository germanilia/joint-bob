// Whether an account may create webhooks, asked before anything is created. It only reads: nothing at the
// provider is created or changed to find out.

export interface Permission {
  /** Null: it cannot be known without creating a webhook. */
  allowed: boolean | null;
  reason: string;
}

export interface ProviderAccess {
  provider: "github" | "gitlab";
  repository: string;
  /** The repository's API address: `…/repos/owner/name` or `…/projects/group%2Fname`. */
  url: string;
  headers: Record<string, string>;
}

const yes: Permission = { allowed: true, reason: "" };
const no = (reason: string): Permission => ({ allowed: false, reason });
const unsure = (reason: string): Permission => ({ allowed: null, reason });
/** Scopes of a classic GitHub token that let it create webhooks. */
const HOOK_SCOPES = ["repo", "admin:repo_hook", "write:repo_hook"];

async function githubPermission(access: ProviderAccess, read: (url: string) => Promise<Response>): Promise<Permission> {
  const repository = await read(access.url);
  if (repository.status === 401) return no("the token is not valid or has expired");
  if (repository.status === 404) return no(`the account cannot see ${access.repository}`);
  if (!repository.ok) return unsure(`GitHub answered ${repository.status}, so the right could not be checked`);
  const { permissions, private: isPrivate } = await repository.json() as { permissions?: { admin: boolean }; private: boolean };
  if (!permissions?.admin) return no(`the account is not an admin of ${access.repository}`);
  // Only classic tokens say what they may do.
  const scopes = repository.headers.get("x-oauth-scopes");
  if (scopes !== null) {
    const held = scopes.split(",").map((scope) => scope.trim());
    return held.some((scope) => HOOK_SCOPES.includes(scope) || (scope === "public_repo" && !isPrivate)) ? yes : no("its token has neither the repo nor the admin:repo_hook scope");
  }
  const hooks = await read(`${access.url}/hooks`);
  if (hooks.status === 403 || hooks.status === 404) return no("its fine-grained token has no Webhooks permission; it needs Webhooks: write");
  return unsure("its fine-grained token can read webhooks; whether it may also create them (Webhooks: write) shows only when creating");
}

async function gitlabPermission(access: ProviderAccess, read: (url: string) => Promise<Response>): Promise<Permission> {
  const hooks = await read(`${access.url}/hooks`);
  if (hooks.status === 401) return no("the token is not valid, has expired or may not use the API");
  if (hooks.status === 404) return no(`the account cannot see ${access.repository}`);
  if (hooks.status === 403) return no("it needs the Maintainer role and the api scope");
  if (!hooks.ok) return unsure(`GitLab answered ${hooks.status}, so the right could not be checked`);
  const token = await read(access.url.replace(/\/projects\/[^/]+$/, "/personal_access_tokens/self"));
  if (!token.ok) return unsure("GitLab does not say which scopes this token has; it needs the api scope");
  const { scopes } = await token.json() as { scopes: string[] };
  return scopes.includes("api") ? yes : no("its token lacks the api scope");
}

export async function webhookPermission(access: ProviderAccess): Promise<Permission> {
  const read = (url: string) => fetch(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(20_000), headers: { ...access.headers, "User-Agent": "joint-bob" } });
  try {
    return await (access.provider === "github" ? githubPermission(access, read) : gitlabPermission(access, read));
  } catch (error) {
    console.warn("AI-DLC could not check a webhook permission", error instanceof Error ? error.message : error);
    // A server of one's own fails in ways the public ones do not.
    const code = (error as { cause?: { code?: string } }).cause?.code ?? "";
    const { host } = new URL(access.url);
    if (/CERT|UNABLE_TO_VERIFY/.test(code)) return no(`this machine does not accept the certificate of ${host} (${code}). Add your company's certificate authority to this machine's trusted certificates, then restart Joint Bob`);
    if (/^(ENOTFOUND|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH)$/.test(code)) return no(`this machine cannot reach ${host} (${code})`);
    return unsure(`${access.provider === "github" ? "GitHub" : "GitLab"} did not answer, so the right could not be checked`);
  }
}
