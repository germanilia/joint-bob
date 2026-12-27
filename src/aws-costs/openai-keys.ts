// The keys of an organization of OpenAI: those its projects call models with, and the admin keys, which can do anything to the
// organization and call no models. OpenAI never tells a whole key again, only how it begins and ends.
import { mapWithConcurrency } from "../concurrency.js";
import type { OpenAiClient } from "./openai-client.js";

interface Owner { name?: string; user?: { name?: string; email?: string } | null; service_account?: { name?: string } | null }
interface Listed { id: string; name: string | null; redacted_value: string; created_at: number; status?: "active" | "inactive"; owner: Owner }

export interface OpenAiKey { id: string; name: string; /** How it begins and ends. */ redacted: string; createdAt: number; owner: string; /** Null for an admin key. */ project: { id: string; name: string } | null }

const ownerName = ({ name, user, service_account: service }: Owner): string => user?.email ?? user?.name ?? service?.name ?? name ?? "";
const keyFrom = ({ id, name, redacted_value: redacted, created_at: created, owner }: Listed, project: OpenAiKey["project"]): OpenAiKey => ({ id, name: name || redacted, redacted, createdAt: created * 1000, owner: ownerName(owner), project });

const PROJECTS_AT_ONCE = 8;

/** Every key that works: of all the projects, with the admin keys, or only of some projects. */
export async function readKeys(openAi: OpenAiClient, members: string[]): Promise<OpenAiKey[]> {
  const projects = (await openAi.list<{ id: string; name: string }>("/projects")).filter(({ id }) => !members.length || members.includes(id));
  // Keys of people who left a project are only listed when they are asked for. A list of those that work can be behind.
  const ofProjects = await mapWithConcurrency(projects, PROJECTS_AT_ONCE, async ({ id, name }) => (await openAi.list<Listed>(`/projects/${id}/api_keys`, { owner_project_access: "any" })).filter(({ status }) => status !== "inactive").map((key) => keyFrom(key, { id, name })));
  const admin = members.length ? [] : await openAi.list<Listed>("/admin_api_keys");
  return [...ofProjects.flat(), ...admin.map((key) => keyFrom(key, null))];
}

/** Whether a listed key can be this one, by how it begins and ends: "sk-admin...xyz". */
export function isSameKey(redacted: string, key: string): boolean {
  const parts = redacted.split(/[.*]+/);
  return key.startsWith(parts[0]) && key.endsWith(parts[parts.length - 1]);
}
