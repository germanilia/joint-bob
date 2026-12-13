// How the owner reaches an executor: straight to a URL (development and tests) or through AgentCore Runtime's
// WebSocket endpoint, signed with the chosen AWS account's keys.
import { createHash, createHmac, type Hash as NodeHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { SignatureV4 } from "@smithy/signature-v4";
import type { SourceData } from "@smithy/types";
import WebSocket from "ws";
import type { ExecutorTarget } from "./executor-link.js";

const run = promisify(execFile);

/** SignatureV4 wants a hash constructor; Node's crypto already has one. */
class Sha256 {
  private readonly hash: NodeHash | ReturnType<typeof createHmac>;
  constructor(secret?: SourceData) { this.hash = secret === undefined ? createHash("sha256") : createHmac("sha256", secret as string | Uint8Array); }
  update(data: SourceData): void { this.hash.update(typeof data === "string" ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)); }
  async digest(): Promise<Uint8Array> { return this.hash.digest(); }
  reset(): void { throw new Error("A signing hash is used once"); }
}

function open(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers, maxPayload: 64 * 1024 * 1024, perMessageDeflate: false });
    ws.once("open", () => resolve(ws));
    ws.once("unexpected-response", (_request, response) => reject(new Error(`The executor refused the connection (HTTP ${response.statusCode})`)));
    ws.once("error", reject);
  });
}

export function directTarget(url: string): ExecutorTarget { return { open: () => open(url) }; }

export interface AwsKeys { AWS_ACCESS_KEY_ID: string; AWS_SECRET_ACCESS_KEY: string; AWS_SESSION_TOKEN?: string }

/** One AgentCore Runtime session, named by the run so a reconnect reaches the same microVM. */
export function agentcoreTarget(input: { region: string; runtimeArn: string; sessionId: string; keys: AwsKeys }): ExecutorTarget {
  const host = `bedrock-agentcore.${input.region}.amazonaws.com`;
  const runtimePath = `/runtimes/${encodeURIComponent(input.runtimeArn)}`;
  const signer = new SignatureV4({
    service: "bedrock-agentcore", region: input.region, sha256: Sha256,
    credentials: { accessKeyId: input.keys.AWS_ACCESS_KEY_ID, secretAccessKey: input.keys.AWS_SECRET_ACCESS_KEY, ...(input.keys.AWS_SESSION_TOKEN ? { sessionToken: input.keys.AWS_SESSION_TOKEN } : {}) },
  });
  return {
    async open() {
      const signed = await signer.sign({
        method: "GET", protocol: "https:", hostname: host, path: `${runtimePath}/ws`, query: {},
        headers: { host, "x-amzn-bedrock-agentcore-runtime-session-id": input.sessionId },
      });
      return open(`wss://${host}${runtimePath}/ws`, signed.headers as Record<string, string>);
    },
    async stop() {
      await run("aws", ["bedrock-agentcore", "stop-runtime-session", "--agent-runtime-arn", input.runtimeArn, "--runtime-session-id", input.sessionId, "--region", input.region],
        { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...input.keys, AWS_PAGER: "" }, timeout: 60_000 });
    },
  };
}
