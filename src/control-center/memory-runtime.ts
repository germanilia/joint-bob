import { z } from "zod";
import type { AuthSession } from "../auth.js";
import { askSystemOneChoices } from "../classifiers/typesafe.js";
import { bobDecisionModel } from "../server/bob.js";
import { projectsWithSharedNames } from "../server/projects.js";
import { BobActionError, bobSays, registerBobAction } from "./bob-actions.js";
import { registerBobContextProvider, registerBobExchangeObserver, type BobTurn } from "./bob-hooks.js";
import { askBobDecisionChoices, askBobMemoryAgent, resolveBobModels } from "./bob-models.js";
import { bobDatabase } from "./bob-store.js";
import { learnFromExchange, useMemory, type MemoryDeps } from "./memory.js";
import { ensureMemorySchema, keepChange, MemoryError, memoryRoot, revertChange, type MemoryChange, type MemoryContext } from "./memory-store.js";

/** Bob's memory for one account: the node's database for the changes, the account's folder for the topics. */
export async function memoryContextFor(accountId: string): Promise<MemoryContext> {
  const db = await bobDatabase();
  ensureMemorySchema(db);
  return { db, accountId, root: memoryRoot(accountId) };
}

/** The decision model and memory model Bob uses (honoring node-local Bob model settings). */
async function memoryDeps(turn: BobTurn): Promise<MemoryDeps> {
  const [projects, db] = await Promise.all([
    projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false }),
    bobDatabase(),
  ]);
  const effective = resolveBobModels(db, turn.session);
  const hasConfiguredDecision = Boolean(effective.decisionModel && effective.decisionModel.provider !== "local");
  const legacyModel = hasConfiguredDecision ? null : await bobDecisionModel(projects, turn.settings);
  const project = projects.find((candidate) => candidate.id === turn.project?.id) ?? projects[0];
  return {
    stateCharacters: hasConfiguredDecision ? 3_500 : (legacyModel?.target.stateCharacters ?? 3_500),
    ask: async (state, questions) => hasConfiguredDecision
      ? askBobDecisionChoices({ db, session: turn.session, state, questions })
      : legacyModel
        ? askSystemOneChoices(legacyModel.target, state, questions, legacyModel.apiKey)
        : null,
    ...effective.memoryModel !== "off" ? {
      agent: async (step) => {
        const answer = await askBobMemoryAgent({
          db,
          session: turn.session,
          settings: turn.settings,
          instructions: step.instructions,
          material: step.material,
          projectId: project?.id,
          cwd: project?.path,
        });
        return answer ?? "";
      },
    } : {},
  };
}

registerBobContextProvider("memory", async (turn) => useMemory(await memoryContextFor(turn.session.accountId), turn, () => memoryDeps(turn)));

registerBobExchangeObserver("memory", async (turn, reply) => {
  await learnFromExchange(await memoryContextFor(turn.session.accountId), await memoryDeps(turn), turn, reply);
});

const actionData = z.object({ changeId: z.string().min(1).max(100) });

/** What a Keep or Revert button on one of Bob's messages does; the button only exists on a message about that change. */
function settleFromChat(verb: string, run: (ctx: MemoryContext, id: string) => MemoryChange) {
  return async ({ session, db, action }: { session: AuthSession; db: Awaited<ReturnType<typeof bobDatabase>>; action: { data?: Record<string, unknown> } }) => {
    ensureMemorySchema(db);
    try {
      const change = run({ db, accountId: session.accountId, root: memoryRoot(session.accountId) }, actionData.parse(action.data).changeId);
      return [bobSays(db, session, `${verb} "${change.topic}".`, { via: "Memory", importance: "fyi" })];
    } catch (error) {
      if (error instanceof MemoryError) throw new BobActionError(error.status, error.message);
      throw error;
    }
  };
}

registerBobAction("memory-keep", settleFromChat("Kept", keepChange));
registerBobAction("memory-revert", settleFromChat("Reverted", revertChange));
