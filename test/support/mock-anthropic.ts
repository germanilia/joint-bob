import http from "node:http";
import type { AddressInfo } from "node:net";

export interface MockRequest { path: string; authorization: string | undefined; body: Record<string, any> }

/**
 * A stand-in for api.anthropic.com that speaks enough of the Messages API for `claude -p`: a prompt that says
 * `WRITE <path>` is answered with a Write tool call, the tool's result with a closing text, anything else with "pong".
 */
export async function startMockAnthropic(): Promise<{ origin: string; requests: MockRequest[]; close(): void }> {
  const requests: MockRequest[] = [];
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    requests.push({ path: request.url ?? "", authorization: request.headers.authorization, body });
    if (request.url?.startsWith("/v1/messages/count_tokens")) { response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 5 })); return; }
    const messages: any[] = body.messages ?? [];
    const last = messages.at(-1);
    const lastBlocks: any[] = Array.isArray(last?.content) ? last.content : [{ type: "text", text: String(last?.content ?? "") }];
    const answered = lastBlocks.some((block) => block.type === "tool_result");
    const asked = messages.flatMap((message) => Array.isArray(message.content) ? message.content : [{ type: "text", text: String(message.content) }])
      .filter((block) => block.type === "text").map((block) => String(block.text)).join("\n");
    const target = /WRITE (\S+)/.exec(asked)?.[1];
    const useTool = Boolean(target) && !answered && Array.isArray(body.tools) && body.tools.some((tool: { name: string }) => tool.name === "Write");
    const text = answered ? "wrote the file" : "pong";
    const message = { id: "msg_mock", type: "message", role: "assistant", model: body.model, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ...message, content: [{ type: "text", text }], stop_reason: "end_turn" }));
      return;
    }
    const events: Array<[string, object]> = [["message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null } }]];
    if (useTool) {
      events.push(["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_mock", name: "Write", input: {} } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ file_path: target, content: "written in the microVM" }) } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } }]);
    } else {
      events.push(["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }]);
    }
    events.push(["message_stop", { type: "message_stop" }]);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(""));
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, close: () => { server.close(); } };
}
