// The app with projects whose costs can be followed, for the browser tests of that page. AWS, OpenAI and the AI are stand-ins
// (../fake-aws.ts, ../fake-openai.ts), and everything is on a disposable machine with made-up people.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { webkit, type Browser, type Page } from "playwright-core";
import { buildAccount, sampleAccount, sampleOrganization } from "../aws-costs-sample.js";
import { api, projectNamed, seedDevEnvironment, signIn, startDevNode, stopDevNode, type SignedIn } from "../dev-nodes.js";
import { startFakeAws } from "../fake-aws.js";
import { startFakeOpenAi } from "../fake-openai.js";
import { launchChrome } from "./launch-chrome.js";

/** Tall enough for the list of projects below the other parts of the left column. */
export const DESKTOP = { viewport: { width: 1440, height: 1400 } }, PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true }, TIMEZONE = "Asia/Jerusalem";
/** A whole reading of AWS keeps to the pace AWS allows, so what follows from one takes a while. */
export const READING = { timeout: 45_000 };

export type CostsApp = Awaited<ReturnType<typeof startCostsApp>>;

export async function startCostsApp() {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-aws-costs-ui-")), [environment, fake, openAi] = await Promise.all([seedDevEnvironment(root, 1), startFakeAws(sampleAccount(), buildAccount()), startFakeOpenAi(sampleOrganization())]);
  const node = environment.nodes[0], project = projectNamed(node, "Internal Assistant");
  const server = await startDevNode(environment, node, { AWS_ENDPOINT_URL: fake.url, AWS_EC2_METADATA_SERVICE_ENDPOINT: fake.url, JOINT_BOB_OPENAI_API: openAi.url, JOINT_BOB_AWS_COSTS_AGENT: path.resolve("test/fixtures/aws-costs-agent.mjs"), JOINT_BOB_TEST_MULTI_USER_READY: "1" });
  const session = await signIn(environment, node), executablePath = process.env.JOINT_BOB_TEST_WEBKIT_EXECUTABLE;
  const browser: Browser = executablePath ? await webkit.launch({ headless: true, executablePath, env: { ...process.env, HOME: environment.home } as Record<string, string> }) : await launchChrome({ headless: true });
  /** Errors of the pages, and answers that refused something. */
  const errors: string[] = [], refusals: string[] = [];

  async function ask(body: object, as = session) {
    const answer = await api<any>(node, as, "POST", "/aws-costs", { projectId: project.id, ...body });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body;
  }
  /** Puts the access key of one of the two AWS accounts in Secrets. */
  const saveKey = async (as: SignedIn, label: string, key = "AKIASAMPLE"): Promise<string> => (await api<any>(node, as, "POST", "/secrets/accounts", { label, provider: "aws", replicate: false,
    variables: [{ name: "AWS_ACCESS_KEY_ID", kind: "value", value: key }, { name: "AWS_SECRET_ACCESS_KEY", kind: "value", value: "secret" }] })).body.account.id;
  /** Makes some keys those of the project. */
  async function attach(...accountIds: string[]): Promise<void> {
    assert.equal((await api(node, session, "PUT", `/secrets/scopes/project/${project.id}`, { accountIds })).status, 200);
  }
  const costsOf = async (projectId = project.id) => (await ask({ action: "board", projectId, accounts: [], period: "last-7-days", watching: false })).costs;
  /** Saves some of a project's settings, as another page would. Without a key they are those of a project that is set up. With one, its account is followed as the page would have it, but with its bill, more slowly, and without anything made in AWS. */
  async function save(changes: object, { projectId = project.id, key = "", as = session } = {}): Promise<void> {
    const costs = key ? null : await costsOf(projectId), { defaults, account } = key ? await ask({ action: "options", projectId, timezone: TIMEZONE }, as) : {} as Record<string, never>;
    const settings = costs?.settings ?? { ...defaults, accounts: [{ id: randomUUID(), name: "Production", ...account, credentials: { kind: "account", accountId: key }, scanSeconds: 300, bill: { enabled: true, hours: 8 }, security: { ...account.security, instant: false } }] };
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

  async function close(): Promise<void> {
    await browser.close();
    await stopDevNode(server);
    await Promise.all([fake.close(), openAi.close()]);
    await rm(root, { recursive: true, force: true });
  }
  return { node, project, session, fake, openAi, errors, refusals, ask, save, costsOf, saveKey, attach, enter, member, close };
}

/** Waits until something is as it should be, and says what it is when that takes too long. */
export async function becomes(read: () => Promise<unknown>, wanted: unknown, { timeout } = { timeout: 10_000 }): Promise<void> {
  const end = Date.now() + timeout;
  let found = await read();
  while (!isDeepStrictEqual(found, wanted) && Date.now() < end) {
    await pause(100);
    found = await read();
  }
  assert.deepEqual(found, wanted);
}

/** A control takes no second press until the answer to the first was there for a moment (public/app/action-feedback.js). A person is never that fast. */
export async function rested(page: Page): Promise<void> {
  await page.waitForTimeout(500);
  await page.waitForFunction(() => !document.querySelector(".action-busy"));
}

/** The page slides in when it is shown. */
export const arrived = (page: Page) => page.waitForFunction(() => document.querySelector("#awsCosts")!.getAnimations().length === 0);

/** Waits until everything has its colours after setTheme, which on a busy machine takes longer than that waits. */
export const coloured = (page: Page) => page.waitForFunction(() => !document.getAnimations().some((animation) => animation instanceof CSSTransition));

/** Opens a view of the page and waits until it has what it shows. */
export async function openTab(page: Page, id: string): Promise<void> {
  await page.getByTestId(`aws-tab-${id}`).click();
  await page.locator(`[data-testid="aws-tab-${id}"][aria-pressed="true"]`).waitFor();
  await page.waitForFunction(() => !document.querySelector("#awsCosts .aws-reading"));
}

/** What a button of Bob hands to his chat. */
export interface Subject { title: string; data: string; secretAccountIds: string[]; projectId: string; tune: { label: string } | null }

/** Presses every button of Bob in the view that is open, and gives what each hands over. */
export const pressAll = (page: Page) => page.evaluate(() => {
  const handed: any[] = [], pressed = new AbortController();
  window.addEventListener("bob-subject-chosen", (event) => { const { open, tune, ...subject } = (event as CustomEvent).detail; handed.push({ ...subject, tune: tune && { label: tune.label } }); }, { signal: pressed.signal });
  for (const button of document.querySelectorAll<HTMLElement>("#awsCosts [data-testid^=aws-ask-bob]")) if (button.checkVisibility()) button.click();
  pressed.abort();
  return handed;
}) as Promise<Subject[]>;
