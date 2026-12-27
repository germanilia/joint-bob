// Requests to the AWS services this feature uses. Signed here instead of taking the AWS SDK as a dependency,
// for the reason given in ../s3-client.ts: a handful of requests against several hundred packages.
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { signAwsRequest, type S3Credentials } from "../s3-client.js";
import { parseXml, xmlAt, xmlText, type XmlNode } from "./xml.js";

export type AwsCredentials = S3Credentials;

/** A refusal by an AWS service, with the service's own code (`AccessDeniedException`, `ThrottlingException`, …). */
export class AwsError extends Error {
  constructor(message: string, readonly service: string, readonly status: number, readonly code: string) { super(message); this.name = "AwsError"; }
}

export interface AwsClient {
  /** One action of a service that speaks JSON; `target` names the service version and the action. */
  json<T>(service: string, region: string, target: string, body: object): Promise<T>;
  /** One action of a service that takes a form and answers in XML. */
  query(service: string, region: string, action: string, version: string, parameters?: Record<string, string>): Promise<XmlNode>;
  /** A request to a service with a REST address. */
  rest<T>(service: string, region: string, method: "GET" | "POST", path: string, body?: object): Promise<T>;
  /** A request to a bucket. Answers what S3 says as it is. */
  s3(region: string, method: "GET" | "PUT" | "POST" | "DELETE", path: string, body?: string): Promise<string>;
}

const REQUEST_TIMEOUT_MS = 30_000;
const ATTEMPTS = 5;
/** An address that does not answer is given up sooner, so that it does not hold up everything else. */
const UNANSWERED_ATTEMPTS = 3;
const THROTTLED = /Throttl|TooManyRequests|RequestLimitExceeded|LimitExceededException|SlowDown/;
/** The code of an address that is not found. A service has none in a region where it is not offered. But a name is also not found for a moment when many are looked up at once, or when the machine goes offline. */
export const NO_SUCH_HOST = "ENOTFOUND";
/** Services whose host is not simply their name in the region. IAM has one for all of them. */
const HOSTS: Record<string, (region: string) => string> = { pricing: (region) => `api.pricing.${region}`, sagemaker: (region) => `api.sagemaker.${region}`, iam: () => "iam" };

function endpoint(service: string, region: string): string {
  // The variable the AWS tools read for another address; the tests point it at a local stand-in.
  return process.env.AWS_ENDPOINT_URL ?? `https://${HOSTS[service]?.(region) ?? `${service}.${region}`}.amazonaws.com`;
}

function refusal(service: string, status: number, headers: Headers, body: string): AwsError {
  let code = headers.get("x-amzn-errortype") ?? "";
  let message = "";
  if (body.trimStart().startsWith("<")) {
    const answer = parseXml(body);
    const error = xmlAt(answer, "Error") ?? xmlAt(answer, "Errors", "Error");
    if (error) { code = xmlText(error, "Code"); message = xmlText(error, "Message"); }
  } else {
    try {
      const answer = JSON.parse(body) as { __type?: string; message?: string; Message?: string };
      code ||= answer.__type ?? "";
      message = answer.message ?? answer.Message ?? "";
    } catch { message = body.slice(0, 200); }
  }
  // "com.amazonaws.ce#LimitExceededException:http://…" → "LimitExceededException"
  code = code.split("#").at(-1)!.split(":")[0] || `HTTP ${status}`;
  return new AwsError(message || `${service} answered ${code}`, service, status, code);
}

/** One request, its answer read. A network failure is an `AwsError` with the system's code (`ENOTFOUND`, `ECONNRESET`, …). */
async function exchange(service: string, url: URL, init: RequestInit): Promise<string> {
  let response: Response, text: string;
  try {
    response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    text = await response.text();
  } catch (error) {
    const { cause, name } = error as { cause?: { code?: string }; name: string };
    const code = cause?.code ?? name;
    throw new AwsError(`${url.host} did not answer (${code})`, service, 0, code);
  }
  if (!response.ok) throw refusal(service, response.status, response.headers, text);
  return text;
}

/** Whether AWS only had no time to answer, which says nothing about what was asked or about the credentials. */
export const worthRetrying = ({ code, status }: AwsError): boolean => THROTTLED.test(code) || status === 429 || status >= 500 || status === 0;

/** A client that signs each request with the credentials valid at that moment. A throttled or failing service is asked again, waiting longer each time. */
export function awsClient(credentials: () => Promise<AwsCredentials>): AwsClient {
  async function send(service: string, region: string, method: string, path: string, headers: Record<string, string>, body: string): Promise<string> {
    const url = new URL(path, endpoint(service, region));
    const payloadHash = createHash("sha256").update(body).digest("hex");
    for (let attempt = 1; ; attempt += 1) {
      const signed = signAwsRequest({ method, url, headers, payloadHash, credentials: await credentials(), region, service });
      try { return await exchange(service, url, { method, headers: signed, ...(method === "GET" ? {} : { body }) }); }
      catch (error) { if (attempt >= ((error as AwsError).status ? ATTEMPTS : UNANSWERED_ATTEMPTS) || !worthRetrying(error as AwsError)) throw error; }
      await wait(250 * 2 ** attempt * (0.75 + Math.random() / 2));
    }
  }
  return {
    async json<T>(service: string, region: string, target: string, body: object) {
      // CloudWatch ("GraniteService") and SQS want version 1.0.
      const version = /^(GraniteService|AmazonSQS)/.test(target) ? "1.0" : "1.1";
      const answer = await send(service, region, "POST", "/", { "content-type": `application/x-amz-json-${version}`, "x-amz-target": target }, JSON.stringify(body));
      // An action that only does something may answer nothing.
      return (answer ? JSON.parse(answer) : {}) as T;
    },
    async query(service, region, action, version, parameters = {}) {
      const form = new URLSearchParams({ Action: action, Version: version, ...parameters });
      return parseXml(await send(service, region, "POST", "/", { "content-type": "application/x-www-form-urlencoded; charset=utf-8" }, form.toString()));
    },
    async rest<T>(service: string, region: string, method: "GET" | "POST", path: string, body?: object) {
      return JSON.parse(await send(service, region, method, path, { "content-type": "application/json" }, body ? JSON.stringify(body) : "")) as T;
    },
    // S3 wants to know that what is written arrived whole.
    s3: (region, method, path, body = "") => send("s3", region, method, path, body ? { "content-type": "text/plain", "content-md5": createHash("md5").update(body).digest("base64") } : {}, body),
  };
}
