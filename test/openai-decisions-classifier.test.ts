import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  askOpenAiDecisionsChoices,
  askOpenAiDecisionsPredicates,
  classifyWithOpenAiDecisions,
  OPENAI_DECISIONS_MODEL,
} from "../src/classifiers/openai-decisions.js";
import { getDifficultyClassifier, listDifficultyClassifiers } from "../src/classifiers/registry.js";
import { DIFFICULTY_RUBRIC } from "../src/classifiers/typesafe.js";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function withLoopbackServer(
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
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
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
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

test("classifyWithOpenAiDecisions sends a score question to loopback and maps probabilities and score fallback", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  let capturedAuth: string | undefined;

  await withLoopbackServer(
    (body, req, res) => {
      capturedBody = body;
      capturedAuth = req.headers.authorization;
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        answers: [{
          type: "score",
          name: "complexity",
          score: 5.4,
          confidence: 0.87,
          probabilities: {
            [DIFFICULTY_RUBRIC[4]]: 0.15,
            [DIFFICULTY_RUBRIC[6]]: 0.72,
            [DIFFICULTY_RUBRIC[5]]: 0.13,
          },
        }],
      }));
    },
    async () => {
      const result = await classifyWithOpenAiDecisions("Refactor the job scheduler", "sk-test-key");
      assert.ok(result);
      assert.equal(result.level, 7);
      assert.equal(result.score, 6.4);
      assert.equal(result.confidence, 0.87);
    },
  );

  assert.equal(capturedAuth, "Bearer sk-test-key");
  assert.ok(capturedBody);
  assert.equal(capturedBody.model, OPENAI_DECISIONS_MODEL);
  assert.equal(capturedBody.model, "gpt-6-luna");
  assert.equal(capturedBody.input, "Refactor the job scheduler");
  const questions = capturedBody.questions as Array<Record<string, unknown>>;
  assert.equal(questions.length, 1);
  assert.equal(questions[0].type, "score");
  assert.equal(questions[0].name, "complexity");
  assert.deepEqual(questions[0].levels, [...DIFFICULTY_RUBRIC]);

  // Also tolerates numeric index probabilities ("0".."9") and falls back to Math.round(score) + 1.
  const indexBased = await classifyWithOpenAiDecisions("Fix bug", "sk-test-key", "", async () =>
    jsonResponse(200, {
      answers: [{ type: "score", name: "complexity", score: 2.1, confidence: 0.9, probabilities: { "2": 0.2, "3": 0.8 } }],
    }));
  assert.ok(indexBased);
  assert.equal(indexBased.level, 4);

  const fallbackBased = await classifyWithOpenAiDecisions("Fix bug", "sk-test-key", "", async () =>
    jsonResponse(200, {
      answers: [{ type: "score", name: "complexity", score: 3.6, confidence: 0.75 }],
    }));
  assert.ok(fallbackBased);
  assert.equal(fallbackBased.level, 5);
  assert.equal(fallbackBased.score, 4.6);
  assert.equal(fallbackBased.confidence, 0.75);
});

test("classifyWithOpenAiDecisions with configured options sends a choice question and handles level_N and none", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  const context = {
    options: [
      { level: 6, description: "Complex multi-file change" },
      { level: 2, description: "Tiny obvious fix" },
    ],
  };

  const selected = await classifyWithOpenAiDecisions("Implement feature", "sk-test-key", context, async (_url, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return jsonResponse(200, {
      answers: [{ type: "choice", name: "complexity", choice: "level_6", confidence: 0.91 }],
    });
  });

  assert.deepEqual(selected, { level: 6, score: 6, confidence: 0.91 });
  assert.ok(capturedBody);
  const questions = capturedBody.questions as Array<{ type: string; name: string; choices: Array<{ value: string; description: string }> }>;
  assert.equal(questions.length, 1);
  assert.equal(questions[0].type, "choice");
  assert.equal(questions[0].name, "complexity");
  assert.deepEqual(questions[0].choices, [
    { value: "level_2", description: "Tiny obvious fix" },
    { value: "level_6", description: "Complex multi-file change" },
    { value: "none", description: "None of the configured options fits. Keep the conversation's current model and reasoning." },
  ]);

  const abstained = await classifyWithOpenAiDecisions("Something else", "sk-test-key", context, async () =>
    jsonResponse(200, {
      answers: [{ type: "choice", name: "complexity", choice: "none", confidence: 0.84 }],
    }));
  assert.deepEqual(abstained, { level: 1, score: 1, confidence: 0.84, abstained: true });
});

test("askOpenAiDecisionsChoices maps multiple choice questions and returns null on missing, invalid, or out-of-catalog answers", async () => {
  const questions = {
    route: { instructions: "Pick route", criteria: { a: "Option A", b: "Option B" } },
    priority: { instructions: "Pick priority", criteria: { low: "Low", high: "High" } },
  };

  let capturedBody: Record<string, unknown> | undefined;
  const okResult = await askOpenAiDecisionsChoices("User wants A urgently", questions, "sk-test-key", async (_url, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return jsonResponse(200, {
      answers: [
        { type: "choice", name: "route", choice: "a", confidence: 0.92 },
        { type: "choice", name: "priority", choice: "high", confidence: 0.88 },
      ],
    });
  });

  assert.deepEqual(okResult, {
    route: { choice: "a", confidence: 0.92 },
    priority: { choice: "high", confidence: 0.88 },
  });
  assert.ok(capturedBody);
  assert.equal(capturedBody.model, "gpt-6-luna");
  assert.equal(capturedBody.input, "User wants A urgently");
  assert.equal((capturedBody.questions as unknown[]).length, 2);

  // Missing answer
  assert.equal(
    await askOpenAiDecisionsChoices("state", questions, "sk-test-key", async () =>
      jsonResponse(200, { answers: [{ type: "choice", name: "route", choice: "a", confidence: 0.9 }] })),
    null,
  );

  // Out-of-catalog choice
  assert.equal(
    await askOpenAiDecisionsChoices("state", questions, "sk-test-key", async () =>
      jsonResponse(200, {
        answers: [
          { type: "choice", name: "route", choice: "unknown", confidence: 0.9 },
          { type: "choice", name: "priority", choice: "high", confidence: 0.8 },
        ],
      })),
    null,
  );

  // Invalid confidence
  assert.equal(
    await askOpenAiDecisionsChoices("state", questions, "sk-test-key", async () =>
      jsonResponse(200, {
        answers: [
          { type: "choice", name: "route", choice: "a", confidence: 1.5 },
          { type: "choice", name: "priority", choice: "high", confidence: 0.8 },
        ],
      })),
    null,
  );
});

test("askOpenAiDecisionsPredicates sends predicate questions, supports nested probability, and throws on error or invalid probability", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  const probabilities = await askOpenAiDecisionsPredicates(
    "Deploy to production",
    { risky: "Is this risky?", reversible: "Is this reversible?" },
    "sk-test-key",
    async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse(200, {
        answers: [
          { type: "predicate", name: "risky", probability: 0.95 },
          { type: "predicate", name: "reversible", answer: { probability: 0.2 } },
        ],
      });
    },
  );

  assert.deepEqual(probabilities, { risky: 0.95, reversible: 0.2 });
  assert.ok(capturedBody);
  assert.deepEqual(capturedBody.questions, [
    { type: "predicate", name: "risky", instructions: "Is this risky?" },
    { type: "predicate", name: "reversible", instructions: "Is this reversible?" },
  ]);

  await assert.rejects(
    () => askOpenAiDecisionsPredicates("state", { risky: "Is this risky?" }, "sk-test-key", async () => jsonResponse(500, { error: "boom" })),
    /500/,
  );

  await assert.rejects(
    () => askOpenAiDecisionsPredicates("state", { risky: "Is this risky?" }, "sk-test-key", async () => jsonResponse(200, { answers: [] })),
    /risky/i,
  );

  await assert.rejects(
    () => askOpenAiDecisionsPredicates(
      "state",
      { risky: "Is this risky?" },
      "sk-test-key",
      async () => jsonResponse(200, { answers: [{ type: "predicate", name: "risky", probability: 1.5 }] }),
    ),
    /probability/i,
  );
});

test("classifyWithOpenAiDecisions handles missing key, retries 429/5xx once, timeouts, and malformed JSON", async () => {
  let called = false;
  assert.equal(await classifyWithOpenAiDecisions("hello", "", "", async () => { called = true; return jsonResponse(200, {}); }), null);
  assert.equal(called, false);

  // Retries 429 once and succeeds
  let retryCalls = 0;
  const recovered = await classifyWithOpenAiDecisions("hello", "sk-test-key", "", async () => {
    retryCalls += 1;
    return retryCalls === 1
      ? jsonResponse(429, { error: "rate limited" })
      : jsonResponse(200, { answers: [{ type: "score", name: "complexity", score: 4, confidence: 0.8 }] });
  });
  assert.equal(retryCalls, 2);
  assert.equal(recovered?.level, 5);

  // Retries 500 once then returns null
  let serverErrCalls = 0;
  assert.equal(
    await classifyWithOpenAiDecisions("hello", "sk-test-key", "", async () => {
      serverErrCalls += 1;
      return jsonResponse(500, { error: "internal" });
    }),
    null,
  );
  assert.equal(serverErrCalls, 2);

  // Timeout / AbortError
  let timeoutCalls = 0;
  assert.equal(
    await classifyWithOpenAiDecisions("hello", "sk-test-key", "", async () => {
      timeoutCalls += 1;
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }),
    null,
  );
  assert.equal(timeoutCalls, 2);

  // Malformed JSON
  assert.equal(
    await classifyWithOpenAiDecisions("hello", "sk-test-key", "", async () => new Response("not-json", { status: 200 })),
    null,
  );

  // Out-of-range score probabilities (negative and > 1) and out-of-range confidence
  assert.equal(
    await classifyWithOpenAiDecisions("hello", "sk-test-key", "", async () =>
      jsonResponse(200, { answers: [{ type: "score", name: "complexity", score: 4, confidence: 0.8, probabilities: { "4": -0.5 } }] })),
    null,
  );
  assert.equal(
    await classifyWithOpenAiDecisions("hello", "sk-test-key", "", async () =>
      jsonResponse(200, { answers: [{ type: "score", name: "complexity", score: 4, confidence: 0.8, probabilities: { [DIFFICULTY_RUBRIC[4]]: 1.5 } }] })),
    null,
  );
  assert.equal(
    await classifyWithOpenAiDecisions("hello", "sk-test-key", "", async () =>
      jsonResponse(200, { answers: [{ type: "score", name: "complexity", score: 4, confidence: 1.2 }] })),
    null,
  );
});

test("registry includes openai-decisions classifier", () => {
  const classifier = getDifficultyClassifier("openai-decisions");
  assert.ok(classifier);
  assert.equal(classifier.id, "openai-decisions");
  assert.equal(classifier.label, "OpenAI Decisions (gpt-6-luna)");
  assert.equal(classifier.variableName, "OPENAI_API_KEY");
  assert.ok(listDifficultyClassifiers().some((entry) => entry.id === "openai-decisions"));
});

test("network guard blocks outbound requests to api.openai.com/v1/decisions in tests", () => {
  const guardPath = fileURLToPath(new URL("./decision-network-guard.mjs", import.meta.url));
  const guardOption = `--import=${guardPath}`;
  const nodeOptions = [process.env.NODE_OPTIONS, guardOption].filter((v, i, arr) => v && arr.indexOf(v) === i).join(" ");
  const result = spawnSync(
    process.execPath,
    ["--eval", "fetch('https://api.openai.com/v1/decisions', { method: 'POST', body: '{}' }).catch(() => {})"],
    { cwd: process.cwd(), env: { ...process.env, NODE_OPTIONS: nodeOptions }, encoding: "utf8" },
  );
  assert.equal(result.status, 86, result.stderr || "outbound OpenAI Decisions request was not blocked");
  assert.match(result.stderr, /Blocked an outbound decision-service request/);
});
