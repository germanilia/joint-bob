// Machines of different people in one cluster, for the tests of AWS costs that one of them reads for the others. AWS and the
// AI are stand-ins.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import WebSocket from "ws";
import { openNodeDatabase } from "../src/node-database.js";
import { api, signIn, type DevEnvironment, type SeededNode, type SignedIn } from "./dev-nodes.js";
import type { FakeAws } from "./fake-aws.js";

export interface Machine { node: SeededNode; session: SignedIn }

/** What a machine is started with to have the stand-ins. */
export const standIns = ({ url }: FakeAws): Record<string, string> => ({ AWS_ENDPOINT_URL: url, AWS_EC2_METADATA_SERVICE_ENDPOINT: url, JOINT_BOB_AWS_COSTS_AGENT: path.resolve("test/fixtures/aws-costs-agent.mjs") });

export async function until<T>(read: () => T | Promise<T>, ready: (value: T) => unknown, what: string): Promise<T> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(value).slice(0, 500)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function done({ node, session }: Machine, method: string, address: string, body?: object): Promise<any> {
  const answer = await api<any>(node, session, method, address, body);
  assert.ok(answer.status < 300, `${method} ${address}: ${answer.status} ${JSON.stringify(answer.body)}`);
  return answer.body;
}

/** Has somebody join a cluster: another machine, or one more person of a machine that is in it already. */
export async function joinCluster(manager: Machine, clusterId: string, person: Machine): Promise<void> {
  const { link } = await done(manager, "POST", `/clusters/${clusterId}/invitations`, { expectedEpoch: 1 });
  await done(person, "POST", "/clusters/join", { link, requestId: randomUUID() });
}

/** Makes a cluster on one machine that another one joins. */
export async function makeCluster(manager: Machine, member: Machine): Promise<string> {
  const { clusterId } = (await done(manager, "POST", "/clusters", { name: "Team" })).snapshot.body;
  await joinCluster(manager, clusterId, member);
  return clusterId;
}

/** Gives one more person an account on a machine, which has to be started for several, and signs them in. */
export async function addPerson(admin: Machine, username: string): Promise<Machine> {
  const { node } = admin, { oneTimePassword } = await done(admin, "POST", "/users", { username, email: `${username}@example.test` });
  const post = (address: string, body: object, headers = {}) => fetch(`${node.url}/api/auth/${address}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const login = await post("login", { username, password: oneTimePassword }), session: SignedIn = { cookie: login.headers.get("set-cookie")!.split(";")[0], csrfToken: (await login.json() as SignedIn).csrfToken };
  const changed = await post("change-password", { currentPassword: oneTimePassword, newPassword: `a-new-password-of-${username}` }, { Cookie: session.cookie, "x-csrf-token": session.csrfToken });
  assert.equal(changed.status, 204);
  return { node, session };
}

/** Signs somebody in on a machine that isn't theirs, once it has heard of them: a few tries before that would lock them out. */
export async function visit(environment: DevEnvironment, node: SeededNode): Promise<Machine> {
  await until(() => {
    const db = openNodeDatabase(path.join(node.dataDir, "node.db"), { readOnly: true });
    try { return db.prepare("SELECT 1 FROM users WHERE username = ? AND home_node_id IS NOT NULL").get(environment.username); } finally { db.close(); }
  }, Boolean, `${environment.username} to be known on the machine they visit`);
  return { node, session: await signIn(environment, node) };
}

/** Shares a project of one machine with a cluster, and waits until another one has it. */
export async function shareProject(owner: Machine, clusterId: string, projectId: string, other: Machine): Promise<void> {
  await done(owner, "PUT", `/clusters/${clusterId}/sharing`, { projectIds: [projectId], workspaceIds: [], confirmOwnedData: true });
  await until(async () => (await done(other, "GET", "/projects?syncStatus=false")).projects as Array<{ id: string }>, (projects) => projects.some(({ id }) => id === projectId), "the other machine to have the project");
}

/** Puts an access key for AWS in the Secrets of a machine. */
export const saveKey = async (machine: Machine, label: string, key: string): Promise<string> => (await done(machine, "POST", "/secrets/accounts", { label, provider: "aws", replicate: false,
  variables: [{ name: "AWS_ACCESS_KEY_ID", kind: "value", value: key }, { name: "AWS_SECRET_ACCESS_KEY", kind: "value", value: "secret" }] })).account.id;

/** Shares a key with a whole cluster, and waits until another machine has it. */
export async function shareKey(owner: Machine, clusterId: string, accountId: string, other: Machine): Promise<void> {
  await done(owner, "PUT", `/secrets/accounts/${accountId}/sharing`, { grants: [{ clusterId, nodeId: null }] });
  await until(async () => (await done(other, "GET", "/secrets")).accounts as Array<{ id: string }>, (accounts) => accounts.some(({ id }) => id === accountId), "the other machine to have the key");
}

/** What the open pages of a machine are told about a project. */
export async function listen({ node, session }: Machine, projectId: string): Promise<{ heard: any[]; close: () => void }> {
  const page = new WebSocket(`${node.url.replace(/^http/, "ws")}/ws?projectId=${projectId}&sessionPath=watch`, { origin: node.url, headers: { Cookie: session.cookie } }), heard: any[] = [];
  page.on("message", (raw) => heard.push(JSON.parse(String(raw))));
  await until(() => heard, (messages) => messages.some((message) => message.type === "watchReady"), "the page to listen");
  return { heard, close: () => page.close() };
}
