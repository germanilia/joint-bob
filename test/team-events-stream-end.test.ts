import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

// The real GET /api/assistant-teams/:id/events handler, run on a real HTTP response with its access check stubbed.
const source = ts.createSourceFile("assistant-teams.ts", readFileSync(new URL("../src/server/routes/assistant-teams.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const route = source.statements.find(statement => ts.isExpressionStatement(statement) && statement.getText(source).startsWith("app.get('/api/assistant-teams/:id/events'"));
assert.ok(route, "assistant-teams.ts registers the team events stream");
const compiled = ts.transpileModule(route.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

test("a membership check that passes after a failed one ended the team stream does not write after end", async () => {
  type Handler = (request: IncomingMessage & { params: { id: string } }, response: ServerResponse, next: (error: unknown) => void) => Promise<void>;
  let handler!: Handler;
  let changed!: (teamId: string, entityIds: string[]) => void;
  // Opening the stream passes its checks at once; later checks wait until the test settles them.
  let holdChecks = false;
  const checks: { resolve: () => void; reject: (error: Error) => void }[] = [];
  class TeamError extends Error {}
  vm.runInNewContext(compiled, {
    app: { get: (_path: string, registered: Handler) => { handler = registered; } },
    id: { parse: (value: string) => value },
    session: () => ({ accountId: "account" }),
    requireTeamMember: () => holdChecks ? new Promise<void>((resolve, reject) => { checks.push({ resolve, reject }); }) : Promise.resolve(),
    onTeamChange: (listener: typeof changed) => { changed = listener; return () => {}; },
    TeamError, JSON,
  });
  const errors: Error[] = [];
  const server = createServer((request, response) => {
    // Without this listener the same error is an uncaught exception that stops the node.
    response.on("error", error => errors.push(error));
    // The check still in flight passes right after a failed check ends the stream, before the response emits close.
    const end = response.end.bind(response);
    response.end = ((...args: Parameters<typeof end>) => { end(...args); checks[0].resolve(); return response; }) as typeof response.end;
    void handler(Object.assign(request, { params: { id: "team" } }), response, error => { throw error; });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as { port: number };
    const stream = await fetch(`http://127.0.0.1:${port}/api/assistant-teams/team/events`);
    const reader = stream.body!.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /"teamId":"team"/);
    // A change starts a check that is still running when the team is deleted; the next change's check fails first.
    holdChecks = true;
    changed("team", ["before-delete"]);
    changed("team", ["after-delete"]);
    checks[1].reject(new TeamError("Unknown team"));
    assert.equal((await reader.read()).done, true, "the stream ends once a check fails");
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(errors.map(error => error.message), []);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
