import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { masterSettingsSchema } from "../src/bob-master/core.js";
import { checkCandidate, masterOpenAiDecisionAccounts } from "../src/bob-master/providers.js";
import { decisionModelTarget, routeAssistantMessage } from "../src/classifiers/conversation-routing.js";
import { OPENAI_DECISIONS_MODEL } from "../src/classifiers/openai-decisions.js";
import { askSystemOneChoices } from "../src/classifiers/typesafe.js";
import { getClusterNode } from "../src/cluster.js";
import { checkGuardian, type GuardianIdentity } from "../src/guardian/check.js";
import {
  askGuardianModel,
  clearGuardianModelCache,
  GuardianModelError,
  openaiDecisionsTarget,
} from "../src/guardian/model.js";
import { DEFAULT_GUARDIAN_SETTINGS, guardianRelayPolicySchema, guardianSettingsSchema } from "../src/guardian/rules.js";
import { updateGuardianSettings } from "../src/guardian/settings.js";
import { classifyForRouting } from "../src/routing-decision.js";
import { deleteSecretAccount, saveSecretAccount } from "../src/secrets.js";
import { save, settingsDatabase } from "../src/settings-store.js";
import { addProject } from "../src/store.js";
import { systemAiDefaults, systemAiSchema, systemAiSettings, type SystemAiSettings } from "../src/system-ai-config.js";
import { systemDecisionKey } from "../src/system-ai.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

async function withLoopbackDecisions(
  handler: (body: Record<string, unknown>, req: IncomingMessage, res: ServerResponse) => void,
  run: (endpoint: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      handler(parsed, req, res);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const previous = process.env.JOINT_BOB_OPENAI_DECISIONS_ENDPOINT;
  const endpoint = `http://127.0.0.1:${address.port}/v1/decisions`;
  process.env.JOINT_BOB_OPENAI_DECISIONS_ENDPOINT = endpoint;
  try {
    await run(endpoint);
  } finally {
    if (previous === undefined) delete process.env.JOINT_BOB_OPENAI_DECISIONS_ENDPOINT;
    else process.env.JOINT_BOB_OPENAI_DECISIONS_ENDPOINT = previous;
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
}

test("backward compatibility: stored systemAI JSON without openaiAccountId parses with openaiAccountId: null", (t) => {
  t.after(() => save(settingsDatabase(), "systemAI", JSON.stringify(systemAiDefaults())));
  const legacy = {
    decision: { model: "typesafe", typesafeAccountId: null, layaAccountId: null },
    operations: { feedback: null, knowledge: null },
    quality: { modelId: "" },
    profiles: { claude: null, pi: null, kiro: null, "openai-codex": null },
    routing: { enabled: true, shareWithRelay: true },
  };
  const parsed = systemAiSchema.parse(legacy);
  assert.equal(parsed.decision.openaiAccountId, null);
  save(settingsDatabase(), "systemAI", JSON.stringify(legacy));
  assert.equal(systemAiSettings().decision.openaiAccountId, null);
});

test("PUT /api/system-ai with openai-decisions persists and GET /api/system-ai reports decision ready without leaking secrets", { timeout: 120000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-openai-sysai-"));
  const env = await seedDevEnvironment(root, 1);
  const [node] = env.nodes;
  const servers = [];
  try {
    servers.push(await startDevNode(env, node));
    const auth = await signIn(env, node);
    const created = await api<{ account: { id: string } }>(node, auth, "POST", "/secrets/accounts", {
      label: "OpenAI Decisions Key",
      provider: "openai",
      variables: [{ name: "OPENAI_API_KEY", kind: "value", value: "sk-synthetic-openai-decisions-secret" }],
    });
    assert.equal(created.status, 201);

    const initial = await api<{ system: SystemAiSettings }>(node, auth, "GET", "/system-ai");
    assert.equal(initial.status, 200);
    assert.equal(initial.body.system.decision.openaiAccountId, null);

    const nextSystem: SystemAiSettings = {
      ...initial.body.system,
      decision: {
        ...initial.body.system.decision,
        model: "openai-decisions",
        openaiAccountId: created.body.account.id,
      },
    };
    const saved = await api<{ system: SystemAiSettings; readiness: { decision: string }; routing: { source: string } }>(
      node,
      auth,
      "PUT",
      "/system-ai",
      { system: nextSystem },
    );
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.system.decision.model, "openai-decisions");
    assert.equal(saved.body.system.decision.openaiAccountId, created.body.account.id);
    assert.match(saved.body.readiness.decision, /available on this machine/);
    assert.ok(!JSON.stringify(saved.body).includes("sk-synthetic-openai-decisions-secret"));

    const loaded = await api<{ system: SystemAiSettings; readiness: { decision: string }; secrets: Array<{ id: string; label: string }> }>(node, auth, "GET", "/system-ai");
    assert.equal(loaded.status, 200);
    assert.equal(loaded.body.system.decision.model, "openai-decisions");
    assert.equal(loaded.body.system.decision.openaiAccountId, created.body.account.id);
    assert.match(loaded.body.readiness.decision, /available on this machine/);
    assert.ok(loaded.body.secrets.some((account) => account.id === created.body.account.id));

    const sources = await api<{ openaiDecisionAccounts: Array<{ id: string; label: string }> }>(node, auth, "GET", "/bob-master/sources");
    assert.equal(sources.status, 200);
    assert.ok(sources.body.openaiDecisionAccounts.some((account) => account.id === created.body.account.id));
  } finally {
    await Promise.all(servers.map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  }
});

test("systemDecisionKey('openai-decisions') resolves selected secret, auto-resolves single secret, and throws for zero or multiple unselected accounts", async (t) => {
  await getClusterNode();
  const createdIds: string[] = [];
  t.after(async () => {
    for (const id of createdIds) await deleteSecretAccount(id).catch(() => {});
    save(settingsDatabase(), "systemAI", JSON.stringify(systemAiDefaults()));
  });

  const persist = (config: SystemAiSettings) => save(settingsDatabase(), "systemAI", JSON.stringify(config));
  persist(systemAiDefaults());

  // Zero accounts -> clear error
  assert.throws(() => systemDecisionKey("openai-decisions"), /No system OpenAI key/i);

  // Single account -> auto-resolves
  const first = await saveSecretAccount({
    label: "OpenAI First",
    provider: "openai",
    variables: [{ name: "OPENAI_API_KEY", kind: "value", value: "sk-openai-first" }],
  });
  createdIds.push(first.id);
  assert.equal(systemDecisionKey("openai-decisions"), "sk-openai-first");

  // Multiple accounts without selection -> clear error
  const second = await saveSecretAccount({
    label: "OpenAI Second",
    provider: "openai",
    variables: [{ name: "OPENAI_API_KEY", kind: "value", value: "sk-openai-second" }],
  });
  createdIds.push(second.id);
  assert.throws(() => systemDecisionKey("openai-decisions"), /Several OpenAI accounts/i);

  // Selected account -> resolves selected
  const config = systemAiDefaults();
  config.decision.model = "openai-decisions";
  config.decision.openaiAccountId = second.id;
  persist(config);
  assert.equal(systemDecisionKey("openai-decisions"), "sk-openai-second");
});

test("classifyForRouting('openai-decisions', ...) calls loopback /v1/decisions and returns classification", async (t) => {
  await getClusterNode();
  const account = await saveSecretAccount({
    label: "Routing OpenAI",
    provider: "openai",
    variables: [{ name: "OPENAI_API_KEY", kind: "value", value: "sk-routing-openai" }],
  });
  t.after(async () => {
    await deleteSecretAccount(account.id).catch(() => {});
    save(settingsDatabase(), "systemAI", JSON.stringify(systemAiDefaults()));
  });
  const config = systemAiDefaults();
  config.decision.model = "openai-decisions";
  config.decision.openaiAccountId = account.id;
  save(settingsDatabase(), "systemAI", JSON.stringify(config));

  let capturedAuth: string | undefined;
  let capturedModel: unknown;
  await withLoopbackDecisions(
    (body, req, res) => {
      capturedAuth = req.headers.authorization;
      capturedModel = body.model;
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        answers: [{ type: "choice", name: "complexity", choice: "level_6", confidence: 0.92 }],
      }));
    },
    async () => {
      const result = await classifyForRouting(
        "openai-decisions",
        "Refactor the multi-service scheduler",
        [
          { level: 2, description: "Small edit" },
          { level: 6, description: "Complex cross-component feature" },
        ],
        { relay: async () => { throw new Error("relay must not be asked"); } },
      );
      assert.equal(result.source, "local");
      assert.deepEqual(result.classification, { level: 6, score: 6, confidence: 0.92 });
    },
  );
  assert.equal(capturedAuth, "Bearer sk-routing-openai");
  assert.equal(capturedModel, OPENAI_DECISIONS_MODEL);
});

test("routeAssistantMessage and askSystemOneChoices with openai-decisions route continue, new, and recall via loopback /v1/decisions", async () => {
  const choices = ["topic_0", "new_topic", "recall_history"];
  let callIndex = 0;

  await withLoopbackDecisions(
    (body, req, res) => {
      assert.equal(req.headers.authorization, "Bearer sk-route-assistant");
      assert.equal(body.model, OPENAI_DECISIONS_MODEL);
      const questions = body.questions as Array<{ type: string; name: string }>;
      if (questions[0].name === "route") {
        const chosen = choices[callIndex++];
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          answers: [{ type: "choice", name: "route", choice: chosen, confidence: 0.91 }],
        }));
      } else {
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          answers: [{ type: "choice", name: "verdict", choice: "good", confidence: 0.89 }],
        }));
      }
    },
    async () => {
      const base = {
        classifierId: "openai-decisions" as const,
        apiKey: "sk-route-assistant",
        message: "Let's keep working on that",
        recentMessages: ["User: Start deploy"],
        topics: [{ id: "topic-alpha", title: "Deploy", summary: "Deploying service" }],
      };
      assert.deepEqual(await routeAssistantMessage(base), { kind: "continue", topicId: "topic-alpha" });
      assert.deepEqual(await routeAssistantMessage({ ...base, message: "New unrelated topic" }), { kind: "new" });
      assert.deepEqual(await routeAssistantMessage({ ...base, message: "What did we decide yesterday?" }), { kind: "recall" });

      const resolved = await decisionModelTarget("openai-decisions", "sk-route-assistant");
      assert.ok(resolved);
      assert.equal(resolved.target.protocol, "openai-decisions");
      const verdict = await askSystemOneChoices(
        resolved.target,
        "Conversation transcript",
        { verdict: { instructions: "Rate it", criteria: { good: "Good", bad: "Bad" } } },
        resolved.apiKey,
      );
      assert.deepEqual(verdict, { verdict: { choice: "good", confidence: 0.89 } });
    },
  );
});

test("Guardian with openaiDecisionsTarget calls loopback /v1/decisions predicate, handles checkGuardian, and rejects HTTP 500 or invalid probabilities with GuardianModelError", async (t) => {
  await getClusterNode();
  clearGuardianModelCache();
  const account = await saveSecretAccount({
    label: "Guardian OpenAI",
    provider: "openai",
    variables: [{ name: "OPENAI_API_KEY", kind: "value", value: "sk-guardian-openai" }],
  });
  t.after(async () => {
    clearGuardianModelCache();
    updateGuardianSettings(DEFAULT_GUARDIAN_SETTINGS);
    await deleteSecretAccount(account.id).catch(() => {});
    save(settingsDatabase(), "systemAI", JSON.stringify(systemAiDefaults()));
  });

  // Schema accepts openai-decisions for both local settings and relay policy.
  assert.equal(
    guardianSettingsSchema.parse({ ...DEFAULT_GUARDIAN_SETTINGS, model: "openai-decisions" }).model,
    "openai-decisions",
  );
  assert.equal(
    guardianRelayPolicySchema.parse({
      model: "openai-decisions",
      layaUrl: "",
      rules: [DEFAULT_GUARDIAN_SETTINGS.rules[0]],
    }).model,
    "openai-decisions",
  );

  // Valid predicate response
  let mode: "ok" | "http500" | "invalidProb" = "ok";
  await withLoopbackDecisions(
    (body, req, res) => {
      assert.equal(req.headers.authorization, "Bearer sk-guardian-openai");
      assert.equal(body.model, OPENAI_DECISIONS_MODEL);
      if (mode === "http500") {
        res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "boom" }));
        return;
      }
      if (mode === "invalidProb") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          answers: [{ type: "predicate", name: "danger", probability: 1.5 }],
        }));
        return;
      }
      const questions = body.questions as Array<{ name: string; type: string }>;
      assert.ok(questions.every((q) => q.type === "predicate"));
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        answers: questions.map((q) => ({ type: "predicate", name: q.name, probability: 0.94 })),
      }));
    },
    async () => {
      const target = openaiDecisionsTarget("sk-guardian-openai");
      const probs = await askGuardianModel(target, "rm -rf /", { danger: "Is this dangerous?" }, fetch, "test-ok", false);
      assert.deepEqual(probs, { danger: 0.94 });

      mode = "http500";
      await assert.rejects(
        () => askGuardianModel(target, "rm -rf /", { danger: "Is this dangerous?" }, fetch, "test-500", false),
        GuardianModelError,
      );

      mode = "invalidProb";
      await assert.rejects(
        () => askGuardianModel(target, "rm -rf /", { danger: "Is this dangerous?" }, fetch, "test-invalid", false),
        GuardianModelError,
      );

      // End-to-end checkGuardian using System AI OpenAI key
      mode = "ok";
      const sysConfig = systemAiDefaults();
      sysConfig.decision.model = "openai-decisions";
      sysConfig.decision.openaiAccountId = account.id;
      save(settingsDatabase(), "systemAI", JSON.stringify(sysConfig));
      const project = await addProject("Guardian OpenAI Project", path.join(os.tmpdir(), `jb-guardian-openai-${Date.now()}`), { writeInstructions: false });
      updateGuardianSettings({ ...DEFAULT_GUARDIAN_SETTINGS, enabled: true, model: "openai-decisions" });
      const identity: GuardianIdentity = {
        projectId: project.id,
        conversationId: "guardian-openai-conv",
        harness: "pi",
        cwd: process.cwd(),
        canReplaceTool: true,
      };
      const verdict = await checkGuardian(identity, {
        kind: "tool",
        tool: "bash",
        category: "commands",
        input: { command: "rm -rf /important" },
      });
      assert.equal(verdict.action, "block");

      // When OpenAI Decisions fails and fallback also fails, error reports "OpenAI Decisions unavailable" (not "Laya unavailable")
      mode = "http500";
      const failedVerdict = await checkGuardian(identity, {
        kind: "tool",
        tool: "bash",
        category: "commands",
        input: { command: "rm -rf /another-important" },
      });
      assert.equal(failedVerdict.action, "block");
      if (failedVerdict.action === "block") {
        assert.match(failedVerdict.reason, /OpenAI Decisions unavailable:/);
        assert.doesNotMatch(failedVerdict.reason, /Laya unavailable:/);
      }
    },
  );
});

test("Bob Master checkCandidate with provider openai-decisions resolves OPENAI_API_KEY from saved secret without process.env.OPENAI_API_KEY", async (t) => {
  await getClusterNode();
  const previousEnvKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;

  const first = await saveSecretAccount({
    label: "Master OpenAI 1",
    provider: "openai",
    variables: [{ name: "OPENAI_API_KEY", kind: "value", value: "sk-master-openai-1" }],
  });
  const second = await saveSecretAccount({
    label: "Master OpenAI 2",
    provider: "openai",
    variables: [{ name: "OPENAI_API_KEY", kind: "value", value: "sk-master-openai-2" }],
  });
  t.after(async () => {
    if (previousEnvKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousEnvKey;
    await deleteSecretAccount(first.id).catch(() => {});
    await deleteSecretAccount(second.id).catch(() => {});
    save(settingsDatabase(), "systemAI", JSON.stringify(systemAiDefaults()));
  });

  const accounts = masterOpenAiDecisionAccounts();
  assert.ok(accounts.some((item) => item.id === first.id));
  assert.ok(accounts.some((item) => item.id === second.id));
  assert.equal(
    masterSettingsSchema.parse({ decision: { provider: "openai-decisions", secretAccountId: second.id } }).decision.secretAccountId,
    second.id,
  );

  const sysConfig = systemAiDefaults();
  sysConfig.decision.openaiAccountId = first.id;
  save(settingsDatabase(), "systemAI", JSON.stringify(sysConfig));

  const receivedAuth: Array<string | undefined> = [];
  await withLoopbackDecisions(
    (body, req, res) => {
      receivedAuth.push(req.headers.authorization);
      assert.equal(body.model, OPENAI_DECISIONS_MODEL);
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        answers: [{ type: "predicate", name: "check", probability: 0.96 }],
      }));
    },
    async () => {
      // Explicit secretAccountId
      assert.equal(
        await checkCandidate({ provider: "openai-decisions", secretAccountId: second.id }, "Did it succeed?", "Done"),
        true,
      );
      // Falls back to System AI openaiAccountId
      assert.equal(
        await checkCandidate({ provider: "openai-decisions" }, "Did it succeed?", "Done"),
        true,
      );
    },
  );
  assert.deepEqual(receivedAuth, ["Bearer sk-master-openai-2", "Bearer sk-master-openai-1"]);
});
