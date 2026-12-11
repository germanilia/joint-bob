import assert from "node:assert/strict";
import test from "node:test";

// Just enough DOM for the card: attributes, children, testid lookups and listeners.
class FakeElement {
  children: FakeElement[] = [];
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  listeners = new Map<string, Array<(event: unknown) => unknown>>();
  classList = { add() {} };
  textContent = ""; hidden = false; disabled = false; value = "";
  constructor(public tag: string) {}
  setAttribute(name: string, value: string) { this.attributes.set(name, value); if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-./g, part => part[1].toUpperCase())] = value; }
  append(...nodes: FakeElement[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: FakeElement[]) { this.children = nodes; }
  addEventListener(type: string, listener: (event: unknown) => unknown) { this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]); }
  all(): FakeElement[] { return this.children.flatMap(child => [child, ...child.all()]); }
  querySelector(selector: string) { const id = /data-testid="([^"]+)"/.exec(selector)![1]; return this.all().find(node => node.attributes.get("data-testid") === id || node.dataset.testid === id) ?? null; }
  querySelectorAll(selector: string) { const tags = selector.split(","); return this.all().filter(node => tags.includes(node.tag)); }
}

test("a sign-in card that loses the browser to another window of the person does not file an error report", async () => {
  (globalThis as any).document = { createElement: (tag: string) => new FakeElement(tag) };
  const { createBrowserLoginCard } = await import("../public/app/browser-login-card.js");
  const session = { id: "s", nodeId: "n", state: "running", owner: "human", canControl: false, loginRequest: { id: "r" }, activePageId: "p" };
  const calls: Array<{ action?: string; quietStatuses?: number[] }> = [];
  const refused = Object.assign(new Error("Only the controlling human can use the sign-in card"), { status: 409 });
  const api = async (_url: string, options: { body?: string; quietStatuses?: number[] } = {}) => {
    const action = options.body ? JSON.parse(options.body).action : undefined;
    calls.push({ action, quietStatuses: options.quietStatuses });
    if (action === "readLoginStep") throw refused;
    return { session };
  };
  const host = new FakeElement("div");
  createBrowserLoginCard(host, { api, session, isCurrent: () => true, onSession() {}, onTakeover() {}, onDismiss() {} });
  const status = host.querySelector('[data-testid="browser-login-status"]')!;
  for (let wait = 0; !status.textContent.startsWith("Could not read") && wait < 50; wait++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(calls.filter(call => call.action).map(call => [call.action, call.quietStatuses]), [["takeControl", [409]], ["readLoginStep", [409]]]);
  assert.match(status.textContent, /Could not read sign-in/);
});
