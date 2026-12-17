import { WebSocket } from "ws";
import { realtimeCredential } from "../secrets.js";
import { ModelOutput } from "./output.js";

export function askRealtime(model: string, accountId: string, prompt: string, output: ModelOutput, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const socket = new WebSocket("wss://api.openai.com/v1/realtime?model=" + encodeURIComponent(model), {
    headers: { Authorization: "Bearer " + realtimeCredential(accountId) },
    maxPayload: 1024 * 1024, handshakeTimeout: 8000,
  });
  const timeout = AbortSignal.timeout(45_000);
  return realtimeAnswer(socket, prompt, signal ? AbortSignal.any([signal, timeout]) : timeout, output);
}

export async function realtimeAnswer(socket: WebSocket, prompt: string, signal: AbortSignal, output = new ModelOutput()) {
  let text = "";
  return new Promise<unknown>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    const receive = (data: Buffer) => {
      if (signal.aborted) return;
      try {
        const event = JSON.parse(data.toString());
        if (event.type === "session.created") {
          socket.send(JSON.stringify({ type: "response.create", response: {
            output_modalities: ["text"],
            instructions: "Call submit_response once with the requested JSON object as its arguments.",
            tools: [{ type: "function", name: "submit_response", description: "Return the requested JSON object.",
              parameters: { type: "object", additionalProperties: true } }],
            tool_choice: { type: "function", name: "submit_response" },
            input: [{ type: "message", role: "user", content: [{ type: "input_text", text: prompt }] }],
          } }));
          return;
        } else if (event.type === "response.function_call_arguments.delta") {
          if (typeof event.delta !== "string") throw new Error("Invalid Realtime response.");
          text += event.delta;
          const value = output.read(text);
          if (value === undefined) return;
          resolve(value);
        } else if (event.type === "response.function_call_arguments.done" || event.type === "response.done") {
          resolve(output.finish(event.arguments ?? text));
        } else if (event.type === "error") {
          reject(new Error("OpenAI Realtime rejected the request. Check the saved secret and model access."));
        } else return;
      } catch (error) { reject(error); }
      socket.off("message", receive);
    };
    socket.on("message", receive);
    socket.once("error", () => reject(new Error("Could not connect to OpenAI Realtime. Check the secret, model and network.")));
    socket.once("close", () => {
      signal.removeEventListener("abort", abort);
      reject(new Error("OpenAI Realtime disconnected before the plan was complete."));
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  }).finally(() => {
    socket.removeAllListeners("message");
    socket.terminate();
  });
}
