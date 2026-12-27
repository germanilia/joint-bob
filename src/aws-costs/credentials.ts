// Where the check of an account takes its credentials from. Of AWS that is an access key kept in Secrets, the role of the
// EC2 instance this machine is, a profile of the AWS command line tool (which knows single sign-on, assumed roles and
// container roles), or an IAM role that one of these may take, in the same account or another one. Of OpenAI it is an
// organization's admin key kept in Secrets.
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { awsProfileCredentials } from "../s3-client.js";
import { awsAccountCredentials, openAiAdminKey } from "../secrets.js";
import { awsClient, type AwsCredentials } from "./aws-client.js";
import { xmlText } from "./xml.js";

const ownSourceSchemas = [
  z.object({ kind: z.literal("account"), accountId: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("instance-role") }).strict(),
  z.object({ kind: z.literal("profile"), name: z.string().regex(/^[\w.@+-]{0,128}$/, "A profile name has letters, digits and . _ @ + -") }).strict(),
] as const;
export const credentialSourceSchema = z.discriminatedUnion("kind", [...ownSourceSchemas,
  z.object({ kind: z.literal("role"), roleArn: z.string().regex(/^arn:aws[\w-]*:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/, "A role looks like arn:aws:iam::123456789012:role/name"),
    /** A word the role's owner asks for, or empty. */
    externalId: z.string().regex(/^[\w+=,.@:/-]{0,1224}$/, "An external ID has letters, digits and + = , . @ : / -"),
    /** Who takes the role. */
    base: z.discriminatedUnion("kind", ownSourceSchemas) }).strict(),
]);
export type CredentialSource = z.infer<typeof credentialSourceSchema>;
/** Whose credentials are used in the end: those that take a role, or the source itself. */
export const baseOf = (source: CredentialSource): Exclude<CredentialSource, { kind: "role" }> => source.kind === "role" ? source.base : source;

const METADATA_TIMEOUT_MS = 3_000;
const NO_ROLE = "This machine has no instance role to use: the EC2 metadata service did not answer. Attach a role to the instance, or choose an access key from Secrets.";

/** One request to the instance metadata service (version 2, which wants a session token with every read). */
async function metadata(path: string, init: RequestInit = {}): Promise<string> {
  const base = process.env.AWS_EC2_METADATA_SERVICE_ENDPOINT ?? "http://169.254.169.254";
  let response: Response;
  try { response = await fetch(new URL(path, base), { ...init, signal: AbortSignal.timeout(METADATA_TIMEOUT_MS) }); }
  catch { throw new Error(NO_ROLE); }
  if (response.status === 404) throw new Error("This EC2 instance has no role attached. Attach one, or choose an access key from Secrets.");
  if (!response.ok) throw new Error(`The EC2 metadata service answered ${response.status}`);
  return response.text();
}

let instanceRole: { credentials: AwsCredentials; until: number } | undefined;

/** The credentials of the role attached to this EC2 instance, kept until five minutes before they expire. */
export async function instanceRoleCredentials(now = Date.now()): Promise<AwsCredentials> {
  if (instanceRole && instanceRole.until > now) return instanceRole.credentials;
  const token = await metadata("/latest/api/token", { method: "PUT", headers: { "X-aws-ec2-metadata-token-ttl-seconds": "300" } });
  const headers = { "X-aws-ec2-metadata-token": token };
  const folder = "/latest/meta-data/iam/security-credentials/";
  const role = (await metadata(folder, { headers })).trim().split("\n")[0];
  const answer = JSON.parse(await metadata(folder + role, { headers })) as { AccessKeyId: string; SecretAccessKey: string; Token: string; Expiration: string };
  const credentials = { accessKeyId: answer.AccessKeyId, secretAccessKey: answer.SecretAccessKey, sessionToken: answer.Token };
  instanceRole = { credentials, until: Date.parse(answer.Expiration) - 5 * 60_000 };
  return credentials;
}

/** Tests: forget the role's credentials. */
export function forgetInstanceRole(): void { instanceRole = undefined; }

const takenRoles = new Map<string, { credentials: AwsCredentials; until: number }>();

/** The credentials of a role that was taken for an hour, kept until five minutes before they expire. */
async function roleCredentials(source: Extract<CredentialSource, { kind: "role" }>, now = Date.now()): Promise<AwsCredentials> {
  const key = JSON.stringify(source), held = takenRoles.get(key);
  if (held && held.until > now) return held.credentials;
  const { roleArn, externalId, base } = source;
  const answer = await awsClient(() => credentialsFrom(base)).query("sts", "us-east-1", "AssumeRole", "2011-06-15", { RoleArn: roleArn, RoleSessionName: "joint-bob", DurationSeconds: "3600", ...(externalId ? { ExternalId: externalId } : {}) });
  const field = (name: string): string => xmlText(answer, "AssumeRoleResult", "Credentials", name);
  const credentials = { accessKeyId: field("AccessKeyId"), secretAccessKey: field("SecretAccessKey"), sessionToken: field("SessionToken") };
  takenRoles.set(key, { credentials, until: Date.parse(field("Expiration")) - 5 * 60_000 });
  return credentials;
}

const configFile = (variable: string, name: string): Promise<string> => readFile(process.env[variable] ?? path.join(os.homedir(), ".aws", name), "utf8").catch((error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return "";
  throw error;
});

/** The names of the profiles the AWS command line tool has on this machine. */
export async function machineProfiles(): Promise<string[]> {
  const [config, keys] = await Promise.all([configFile("AWS_CONFIG_FILE", "config"), configFile("AWS_SHARED_CREDENTIALS_FILE", "credentials")]);
  const named = [...config.matchAll(/^\s*\[\s*(?:profile\s+)?([\w.@+-]+)\s*\]/gm), ...keys.matchAll(/^\s*\[\s*([\w.@+-]+)\s*\]/gm)].map(([, name]) => name);
  return [...new Set(named)].sort((left, right) => left.localeCompare(right));
}

/** The admin key an organization of OpenAI is read with. The settings take nothing for it but an account in Secrets. */
export const adminKeyFrom = (source: CredentialSource): string => openAiAdminKey((source as Extract<CredentialSource, { kind: "account" }>).accountId);

export async function credentialsFrom(source: CredentialSource): Promise<AwsCredentials> {
  if (source.kind === "instance-role") return instanceRoleCredentials();
  if (source.kind === "role") return roleCredentials(source);
  if (source.kind === "profile") return awsProfileCredentials(source.name);
  const keys = awsAccountCredentials(source.accountId);
  return { accessKeyId: keys.AWS_ACCESS_KEY_ID, secretAccessKey: keys.AWS_SECRET_ACCESS_KEY, sessionToken: keys.AWS_SESSION_TOKEN };
}
