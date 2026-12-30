import { currentModel } from "../retired-models.js";
import type { HarnessModelSettings, HarnessRuntime } from "./runtime.js";

const kept = new WeakSet<HarnessRuntime>();
const named = ({ provider, modelId }: HarnessModelSettings) => `${provider}/${modelId}`;

/**
 * Nothing is run on a retired model where its replacement can run: what a caller or a saved conversation names is
 * replaced first. An agent whose model list lags the release keeps the model that was named, so it goes on working.
 * A conversation moves when it next runs, not when it is opened, so looking at it changes nothing.
 */
export function keepModelsCurrent(runtime: HarnessRuntime): HarnessRuntime {
  if (kept.has(runtime) || typeof runtime.open !== "function") return runtime;
  kept.add(runtime);
  const open = runtime.open.bind(runtime);
  const validate = runtime.validateSettings?.bind(runtime);
  const runnable = async (settings: HarnessModelSettings): Promise<HarnessModelSettings> => {
    const next = { ...settings, ...currentModel(settings.provider, settings.modelId) };
    if (named(next) === named(settings)) return settings;
    try {
      await validate?.(next);
      return next;
    } catch (error) {
      console.warn(`Staying on ${named(settings)}: ${named(next)} cannot run here`, error instanceof Error ? error.message : error);
      return settings;
    }
  };
  if (validate) runtime.validateSettings = async (settings) => validate(await runnable(settings));
  runtime.open = async (options) => {
    const session = await open(options);
    const configure = session.configure.bind(session);
    const prompt = session.prompt.bind(session);
    session.configure = async (settings) => configure(await runnable(settings));
    session.prompt = async (input) => {
      const saved = session.settings();
      const next = await runnable(saved);
      if (next !== saved) await configure(next);
      return prompt(input);
    };
    return session;
  };
  return runtime;
}
