import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const apiSource = (await readFile("public/app/api.js", "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
const homeSource = await readFile("public/app/home-sections.js", "utf8");
const loadClustersSource = homeSource.match(/^async function loadClusters\([\s\S]*?^}$/m)?.[0];
assert.ok(loadClustersSource, "home-sections.js defines loadClusters");

/** The real api() under the home page's loadClusters(); the twin check gets `inventory`. */
async function loadHome(inventory: () => Response) {
  const reported: string[] = [];
  const window = new EventTarget();
  window.addEventListener("joint-bob-client-error", (event) => reported.push((event as CustomEvent).detail.message));
  const globals = { Error, TypeError, window, CustomEvent, Event, AbortSignal, clearTimeout, setTimeout };
  const answers: Record<string, () => Response> = {
    "/api/cluster/node": () => Response.json({ node: { id: "n1" } }),
    "/api/clusters": () => Response.json({ clusters: [] }),
    "/api/twins": () => Response.json({ relationships: [{ status: "active", peer: { nodeId: "n2" } }] }),
    "/api/relays": () => Response.json({ relays: [] }),
    "/api/cluster/inventory": inventory,
  };
  const { api } = runInNewContext(`${apiSource}\n({ api })`, {
    ...globals, console: { warn: () => {} }, state: {}, showSignedOut: () => {}, recordFailure: () => {}, requestStarted: () => () => {}, TextDecoderStream,
    fetch: async (path: string) => answers[path](),
  });
  const clustersState: Record<string, any> = { loaded: false, loading: false, clusters: [], twins: [], inventory: null, inventoryLoading: false };
  const loadClusters = runInNewContext(`${loadClustersSource}\nloadClusters`, {
    ...globals, api, clustersState, state: { authenticated: true, isRemoteLogin: false }, FRESH_MS: 0,
    isNodeAdmin: () => true, isSectionVisible: () => false, renderClusters: () => {}, renderGlanceStrip: () => {},
  });
  await loadClusters();
  return { reported, clustersState };
}

test("the home page's twin check that times out shows no error and sends no report", async () => {
  const { reported, clustersState } = await loadHome(() => { throw new DOMException("signal timed out", "TimeoutError"); });
  assert.deepEqual(reported, []);
  assert.equal(clustersState.inventory, null);
  assert.equal(clustersState.inventoryLoading, false);
  assert.equal(clustersState.twins.length, 1, "the rest of the page is loaded");
});

test("a twin check the app answers with an error is still reported", async () => {
  const { reported } = await loadHome(() => Response.json({ error: "Disk full" }, { status: 500 }));
  assert.equal(reported.length, 1);
  assert.match(reported[0], /GET \/api\/cluster\/inventory: Disk full/);
});
