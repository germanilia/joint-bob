// The app with projects whose AWS costs can be followed, for the browser tests of that page. AWS and the AI are stand-ins
// (../fake-aws.ts), and everything is on a disposable machine with made-up people.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { webkit, type Browser, type Page } from "playwright-core";
import { openNodeDatabase } from "../../src/node-database.js";
import { sampleAccount } from "../aws-costs-sample.js";
import { api, projectNamed, seedDevEnvironment, signIn, startDevNode, stopDevNode, type SignedIn } from "../dev-nodes.js";
import { startFakeAws } from "../fake-aws.js";
import { launchChrome } from "./launch-chrome.js";

/** Tall enough for the list of projects below the other parts of the left column. */
export const DESKTOP = { viewport: { width: 1440, height: 1400 } }, PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true }, TIMEZONE = "Asia/Jerusalem";
/** A whole reading of AWS keeps to the pace AWS allows, so what follows from one takes a while. */
export const READING = { timeout: 45_000 };

export type CostsApp = Awaited<ReturnType<typeof startCostsApp>>;

export async function startCostsApp() {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-aws-costs-ui-")), [environment, fake] = await Promise.all([seedDevEnvironment(root, 1), startFakeAws(sampleAccount())]);
  const node = environment.nodes[0], project = projectNamed(node, "Internal Assistant");
  const server = await startDevNode(environment, node, { AWS_ENDPOINT_URL: fake.url, AWS_EC2_METADATA_SERVICE_ENDPOINT: fake.url, JOINT_BOB_AWS_COSTS_AGENT: path.resolve("test/fixtures/aws-costs-agent.mjs"), JOINT_BOB_TEST_MULTI_USER_READY: "1" });
  const session = await signIn(environment, node), executablePath = process.env.JOINT_BOB_TEST_WEBKIT_EXECUTABLE;
  const browser: Browser = executablePath ? await webkit.launch({ headless: true, executablePath, env: { ...process.env, HOME: environment.home } as Record<string, string> }) : await launchChrome({ headless: true });
  /** Errors of the pages, and answers that refused something. */
  const errors: string[] = [], refusals: string[] = [];

  async function ask(body: object, as = session) {
    const answer = await api<any>(node, as, "POST", "/aws-costs", { projectId: project.id, ...body });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body;
  }
  const saveKey = async (as: SignedIn, label: string): Promise<string> => (await api<any>(node, as, "POST", "/secrets/accounts", { label, provider: "aws", replicate: false,
    variables: [{ name: "AWS_ACCESS_KEY_ID", kind: "value", value: "AKIASAMPLE" }, { name: "AWS_SECRET_ACCESS_KEY", kind: "value", value: "secret" }] })).body.account.id;
  const costsOf = async (projectId = project.id) => (await ask({ action: "overview", projectId, period: "last-7-days", watching: false })).costs;
  /** Saves some of a project's settings, as another page would. Without an account they are those of a project that is set up. */
  async function save(changes: object, { projectId = project.id, account = "", as = session } = {}): Promise<void> {
    const costs = account ? null : await costsOf(projectId);
    const settings = costs?.settings ?? { ...(await ask({ action: "options", projectId, timezone: TIMEZONE }, as)).defaults, credentials: { kind: "account", accountId: account } };
    await ask({ action: "save", projectId, settings: { ...settings, ...changes }, replaces: costs?.savedAt ?? null }, as);
  }

  /** Signs in on a page of its own and stays at `address`, the way a link in a notification opens the app. */
  async function enter(address: string, options: Parameters<Browser["newContext"]>[0] = DESKTOP, person: { username: string; password: string } = environment): Promise<Page> {
    const context = await browser.newContext({ serviceWorkers: "block", timezoneId: TIMEZONE, ...options }), opened = await context.newPage();
    // An alert can lie over what is clicked next, for fifteen seconds.
    context.setDefaultTimeout(20_000);
    await context.addInitScript(() => { localStorage.setItem("joint-bob-start-view", "last"); localStorage.setItem("joint-bob-workspace-column", "projects"); });
    opened.on("pageerror", (error) => errors.push(error.message));
    opened.on("response", (response) => { if (response.status() >= 400 && !response.url().includes("/fonts/")) refusals.push(`${response.status()} ${response.url()}`); });
    await opened.goto(`${node.url}${address}`);
    await opened.getByTestId("login-username-input").fill(person.username);
    await opened.getByTestId("login-password-input").fill(person.password);
    await opened.getByTestId("login-submit-button").click();
    // Going to another address before the answer would cancel it.
    await opened.getByTestId("login-submit-button").waitFor({ state: "hidden" });
    return opened;
  }

  /** A person of this machine who is not its admin, with a project of their own. */
  async function member(username: string) {
    const created = await api<any>(node, session, "POST", "/users", { username, email: `${username}@example.test` }), password = "a-longer-password-1";
    const post = (address: string, body: object, headers = {}) => fetch(`${node.url}/api/auth/${address}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    const login = await post("login", { username, password: created.body.oneTimePassword });
    const as: SignedIn = { cookie: login.headers.get("set-cookie")!.split(";")[0], csrfToken: (await login.json() as SignedIn).csrfToken };
    assert.equal((await post("change-password", { currentPassword: created.body.oneTimePassword, newPassword: password }, { Cookie: as.cookie, "x-csrf-token": as.csrfToken })).status, 204);
    const folder = path.join(root, username);
    await mkdir(folder);
    const own = (await api<any>(node, as, "POST", "/projects", { name: `${username}'s shop`, path: folder, type: `${username}--personal` })).body.project.id as string;
    return { as, own, person: { username, password } };
  }

  /** Makes a project's costs those of somebody else, whom this machine does not know. */
  function giveAway(projectId: string): void {
    const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
    db.exec("PRAGMA busy_timeout = 10000");
    db.prepare("UPDATE aws_cost_monitors SET owner_account_id=? WHERE project_id=?").run("11111111-1111-4111-8111-111111111111", projectId);
    db.close();
  }

  async function close(): Promise<void> {
    await browser.close();
    await stopDevNode(server);
    await fake.close();
    await rm(root, { recursive: true, force: true });
  }
  return { node, project, session, fake, errors, refusals, ask, save, costsOf, saveKey, enter, member, giveAway, close };
}

/** A control takes no second press until the answer to the first was there for a moment (public/app/action-feedback.js). A person is never that fast. */
export async function rested(page: Page): Promise<void> {
  await page.waitForTimeout(500);
  await page.waitForFunction(() => !document.querySelector(".action-busy"));
}

/** The page slides in when it is shown. */
export const arrived = (page: Page) => page.waitForFunction(() => document.querySelector("#awsCosts")!.getAnimations().length === 0);

/** Opens a view of the page and waits until it has what it shows. */
export async function openTab(page: Page, id: string): Promise<void> {
  await page.getByTestId(`aws-tab-${id}`).click();
  await page.locator(`[data-testid="aws-tab-${id}"][aria-pressed="true"]`).waitFor();
  await page.waitForFunction(() => !document.querySelector("#awsCosts .aws-reading"));
}
