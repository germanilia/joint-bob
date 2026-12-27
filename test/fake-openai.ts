// OpenAI on this machine, for the tests of what an organization costs: its bill, what its models use by the minute, its
// projects and keys, and its audit log. The code under test finds it through JOINT_BOB_OPENAI_API. It answers in the form the
// real API does, a few entries at a time, from an organization that the test describes and may change between checks.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeKey {
  id: string;
  name: string | null;
  /** The whole key. OpenAI only ever tells how it begins and ends. */
  value: string;
  createdAt: number;
  /** An address is a person, and another name a service account. */
  owner: string;
  inactive?: boolean;
  /** Its owner left the project. Such a key works, and is only listed when it is asked for. */
  ownerLeft?: boolean;
}
/** A line of a day's bill: tokens of a model, or something without one, such as "web search". */
export interface FakeCost { project: string | null; usd: number; item: string; model?: string; token?: string; quantity?: number; unit?: string }
/** Something in the audit log. `about` is what is under the name of its type. */
export interface FakeEntry { id: string; type: string; at: number; by?: string; from?: string; about?: object }

export interface FakeOrganization {
  id: string;
  title: string | null;
  projects: Array<{ id: string; name: string; archived?: boolean; keys: FakeKey[] }>;
  adminKeys: FakeKey[];
  bill(day: string): FakeCost[];
  /** What each model uses in a minute, such as `{ "gpt-6.3": { input_tokens: 900, output_tokens: 40 } }`. */
  use(at: number): Record<string, Record<string, number>>;
  audit: FakeEntry[];
}
export const emptyOrganization = (): FakeOrganization => ({ id: "org-shop", title: "Shop", projects: [], adminKeys: [], bill: () => [], use: () => ({}), audit: [] });

export interface FakeOpenAi {
  url: string;
  organization: FakeOrganization;
  requests: Array<{ method: string; path: string; asked: URLSearchParams }>;
  /** What the admin keys may not do: "GET /audit_logs", or everything that is a "DELETE". */
  refused: Set<string>;
  close(): Promise<void>;
}

class Refusal extends Error { constructor(readonly status: number, message: string) { super(message); } }

const PAGE = 2, BUCKETS = 25, MINUTE_MS = 60_000, DAY_MS = 86_400_000;
const seconds = (at: number): number => Math.floor(at / 1000);

/** A list, from after the entry that was asked for. */
function listed<T extends { id: string }>(entries: T[], asked: URLSearchParams): object {
  const from = entries.findIndex(({ id }) => id === asked.get("after")) + 1, data = entries.slice(from, from + Math.min(PAGE, Number(asked.get("limit"))));
  return { object: "list", data, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null, has_more: entries.length > from + data.length };
}

/** Days or minutes since the time that was asked for, each with what `read` finds in the part of it that is over. */
function buckets(asked: URLSearchParams, read: (at: number, passed: number) => object[]): object {
  const length = asked.get("bucket_width") === "1m" ? MINUTE_MS : DAY_MS, first = Math.floor(Number(asked.get("start_time")) * 1000 / length) * length, from = Number(asked.get("page") ?? 0), all = Math.ceil((Date.now() - first) / length), to = Math.min(all, from + Math.min(BUCKETS, Number(asked.get("limit"))));
  const data = Array.from({ length: to - from }, (_, index) => { const at = first + (from + index) * length; return { object: "bucket", start_time: seconds(at), end_time: seconds(at + length), results: read(at, Math.min(length, Date.now() - at)) }; });
  return { object: "page", data, has_more: to < all, next_page: to < all ? String(to) : null };
}

const costs = ({ bill }: FakeOrganization, asked: URLSearchParams): object => buckets(asked, (at) => bill(new Date(at).toISOString().slice(0, 10)).filter(({ project }) => !asked.has("project_ids") || asked.getAll("project_ids").includes(project ?? ""))
  .map(({ project, usd, item, model = null, token = null, quantity = null, unit = null }) => ({ object: "organization.costs.result", amount: { value: usd, currency: "usd" }, line_item: item, project_id: project, model, token_type: token, quantity, quantity_unit: unit })));

/** What a kind of model used. An hour or more is added up hour by hour. */
function usage({ use }: FakeOrganization, asked: URLSearchParams, embeddings: boolean): object {
  return buckets(asked, (at, passed) => {
    const minutes = passed / MINUTE_MS, used = new Map<string, Record<string, number>>();
    for (let minute = 0; minute < minutes; minute += 60) for (const [model, tokens] of Object.entries(use(at + minute * MINUTE_MS))) {
      const known = used.get(model) ?? {};
      for (const [kind, count] of Object.entries(tokens)) known[kind] = (known[kind] ?? 0) + count * Math.min(60, minutes - minute);
      used.set(model, known);
    }
    return [...used].filter(([model]) => model.includes("embedding") === embeddings).map(([model, tokens]) => ({ object: `organization.usage.${embeddings ? "embeddings" : "completions"}.result`, model, project_id: null, ...tokens }));
  });
}

/** A key as it is listed. */
function keyShown({ id, name, value, createdAt, owner, inactive }: FakeKey, isAdmin: boolean): { id: string } & Record<string, unknown> {
  const person = { type: "user", user: { id: "user-1", email: owner, name: owner.split("@")[0] } }, program = { type: "service_account", service_account: { id: "svc-1", name: owner } };
  return { object: isAdmin ? "organization.admin_api_key" : "organization.project.api_key", id, name, redacted_value: `${value.slice(0, 8)}...${value.slice(-4)}`, created_at: seconds(createdAt), ...(isAdmin ? {} : { status: inactive ? "inactive" : "active" }), owner: isAdmin ? { type: "user", object: "organization.user", id: "user-1", name: owner } : owner.includes("@") ? person : program };
}

const entryShown = ({ id, type, at, by, from, about }: FakeEntry): { id: string } & Record<string, unknown> => ({ object: "organization.audit_log", id, type, effective_at: seconds(at), actor: { type: "session", session: { user: by ? { id: "user-1", email: by } : null, ip_address: from ?? "203.0.113.7" } }, [type]: about ?? {} });
function audit({ audit: entries }: FakeOrganization, asked: URLSearchParams): object {
  const types = asked.getAll("event_types[]"), since = Number(asked.get("effective_at[gt]") ?? 0);
  return listed(entries.filter(({ at, type }) => seconds(at) > since && (!types.length || types.includes(type))).sort((left, right) => right.at - left.at).map(entryShown), asked);
}

function remove(organization: FakeOrganization, path: string): object {
  const [, projectId, id] = /^\/(?:projects\/([^/]+)|admin_api_keys)(?:\/api_keys)?\/([^/]+)$/.exec(path)!, holder = projectId ? organization.projects.find((project) => project.id === projectId) : undefined, keys = projectId ? holder?.keys ?? [] : organization.adminKeys, index = keys.findIndex((key) => key.id === id);
  if (index < 0) throw new Refusal(404, projectId && !holder ? `Project with ID '${projectId}' not found.` : `No API key with ID '${id}' was found.`);
  keys.splice(index, 1);
  return { object: projectId ? "organization.project.api_key.deleted" : "organization.admin_api_key.deleted", id, deleted: true };
}

function answer(organization: FakeOrganization, method: string, path: string, asked: URLSearchParams): object {
  if (method === "DELETE") return remove(organization, path);
  const [, projectId] = /^\/projects\/([^/]+)\/api_keys$/.exec(path) ?? [];
  if (projectId) return listed(organization.projects.find(({ id }) => id === projectId)!.keys.filter(({ ownerLeft }) => !ownerLeft || asked.get("owner_project_access") === "any").map((key) => keyShown(key, false)), asked);
  switch (path) {
    case "": return { object: "organization", id: organization.id, name: "shop-1", title: organization.title };
    case "/projects": return listed(organization.projects.filter(({ archived }) => !archived || asked.get("include_archived") === "true").map(({ id, name, archived }) => ({ object: "organization.project", id, name, status: archived ? "archived" : "active" })), asked);
    case "/admin_api_keys": return listed(organization.adminKeys.map((key) => keyShown(key, true)), asked);
    case "/costs": return costs(organization, asked);
    case "/usage/completions": case "/usage/embeddings": return usage(organization, asked, path.endsWith("embeddings"));
    case "/audit_logs": return audit(organization, asked);
    default: throw new Refusal(404, `Invalid URL (${method} /v1/organization${path})`);
  }
}

export async function startFakeOpenAi(organization: FakeOrganization): Promise<FakeOpenAi> {
  const refused = new Set<string>(), requests: FakeOpenAi["requests"] = [];
  const fake: FakeOpenAi = { url: "", organization, requests, refused, close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://openai"), method = request.method!, path = url.pathname.replace("/v1/organization", ""), key = request.headers.authorization?.replace("Bearer ", "");
    requests.push({ method, path, asked: url.searchParams });
    try {
      if (!fake.organization.adminKeys.some(({ value }) => value === key)) throw new Refusal(401, "Incorrect API key provided.");
      if (refused.has(method) || refused.has(`${method} ${path}`)) throw new Refusal(403, `You have insufficient permissions for this operation. Missing scopes: api.management.${method === "GET" ? "read" : "write"}.`);
      const body = JSON.stringify(answer(fake.organization, method, path, url.searchParams));
      response.writeHead(200, { "Content-Type": "application/json" }).end(body);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      response.writeHead(error.status, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: error.message, type: "invalid_request_error" } }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
