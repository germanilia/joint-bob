import { modelOrder } from "./model-order.js";
import { field } from "./automation-trigger.js";

/** Automation-only pool selection. Keep saved legacy profiles until explicitly replaced. */
export function createAutomationPoolPicker(anchor, testId, load, { allowProfile = false } = {}) {
  const select = document.createElement("select");
  select.name = "providerPoolId";
  const wrapper = field("Run with pool", select, testId);
  const problem = document.createElement("small");
  problem.hidden = true;
  problem.dataset.testid = `${testId}-problem`;
  const order = document.createElement("div");
  let entries=[];
  wrapper.append(problem,order);
  anchor.after(wrapper);
  let revision = 0, failure = null;
  function options(pools, saved) {
    select.replaceChildren(new Option("Use my current pool", ""), ...pools.map(pool => new Option(pool.name, pool.id)));
    if (saved?.providerPoolId && !pools.some(pool => pool.id === saved.providerPoolId)) select.add(new Option("Unavailable pool — choose another", saved.providerPoolId));
    if (allowProfile) select.add(new Option("No pool", "none"), 1);
    else if (saved?.providerProfileId) select.add(new Option("Saved profile (legacy) — choose a pool to replace", `profile:${saved.providerProfileId}`));
    select.value = saved?.providerPoolId || (saved?.providerProfileId ? allowProfile ? "none" : `profile:${saved.providerProfileId}` : "");
  }
  options([], null);
  return {
    element: wrapper,
    select,
    async refresh(saved = null) {
      entries=structuredClone(saved?.preferredModels ?? []);
      order.replaceChildren(modelOrder(entries));
      const current = ++revision;
      failure = null; problem.hidden = true; select.disabled = true; options([], saved);
      try {
        const body = await load();
        if (current !== revision) return;
        options(body.pools, saved);
        return body;
      } catch (error) {
        if (current !== revision) return;
        failure = error;
        problem.textContent = "Subscription pools could not be loaded. Reopen the form to retry.";
        problem.hidden = false;
      } finally {
        if (current === revision) select.disabled = false;
      }
    },
    value() {
      if (select.disabled) throw new Error("Subscription pools are still loading.");
      if (failure) throw new Error("Subscription pools could not be loaded. Reopen the form to retry.");
      return select.value.startsWith("profile:")
        ? { providerProfileId: select.value.slice(8), providerPoolId: null }
        : { providerProfileId: null, providerPoolId: select.value || null, ...(entries.length ? {preferredModels:entries} : {}) };
    },
  };
}
