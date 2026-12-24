// The Test button of a model exists to find out whether the model answers. When it does not, the button's own
// line says so: it used to be an error toast and an error report as well.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

type Node = Record<string, any>;

function element(): Node {
  const node: Node = { textContent: "", className: "", value: "", hidden: false, disabled: false, dataset: {}, children: [] as Node[], listeners: {} as Record<string, () => Promise<void>> };
  node.classList = { add: (name: string) => { node.className += ` ${name}`; }, remove() {} };
  node.append = (...items: Node[]) => { node.children.push(...items); };
  node.add = node.append;
  node.replaceChildren = (...items: Node[]) => { node.children = items; };
  node.addEventListener = (type: string, listener: () => Promise<void>) => { node.listeners[type] = listener; };
  node.all = () => node.children.flatMap((child: Node) => [child, ...(child.all?.() ?? [])]);
  node.querySelector = (selector: string) => node.all().find((child: Node) => child.className?.split(" ").includes(selector.slice(1)));
  return node;
}

test("a model that fails Bob's Test button is told in its card, without a toast or an error report", async () => {
  const source = (await readFile("public/app/bob-settings-ui.js", "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
  const container = element();
  let quiet: number[] = [];
  const api = async (route: string, options: { quietStatuses?: number[] } = {}) => {
    if (route.endsWith("/sources")) return { isAdmin: false, sources: [] };
    if (route.endsWith("/model-settings")) return { models: {}, effectiveModels: {} };
    quiet = Array.from(options.quietStatuses ?? []);
    throw new Error("Model not found: example/example-model");
  };
  const { renderModels } = runInNewContext(`${source}\ninitBobSettingsUi({ container })`, {
    api, container, toast: {}, document: { createElement: element }, Option: class { constructor(public text: string, public value: string) {} },
  });
  await renderModels();
  const card = container.children.find((child: Node) => child.dataset.role === "assistant");
  await card.querySelector(".bob-model-test").listeners.click();
  assert.equal(card.querySelector(".bob-model-status").textContent, "Model not found: example/example-model");
  assert.match(card.querySelector(".bob-model-status").className, /\berr\b/);
  assert.deepEqual(quiet, [400, 403, 422, 502], "every answer of the route that says the model cannot be used");
});

test("a model that fails Bob Master's Test button is not an error report either", async () => {
  const source = await readFile("public/app/bob-master-settings.js", "utf8");
  assert.match(source, /"\/api\/bob-master\/test-model", \{\s*method: "POST", body: JSON\.stringify\(\{ kind \}\), quietStatuses: \[502\]/);
});
