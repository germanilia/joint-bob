// Where a project's AWS cost check takes its credentials from: an access key kept in Secrets, the role of the EC2
// instance this machine is, or a profile of the AWS command line tool (which knows single sign-on, assumed roles and
// container roles).
import { z } from "zod";
import { awsProfileCredentials } from "../s3-client.js";
import { awsAccountCredentials } from "../secrets.js";
import type { AwsCredentials } from "./aws-client.js";

export const credentialSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("account"), accountId: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("instance-role") }).strict(),
  z.object({ kind: z.literal("profile"), name: z.string().regex(/^[\w.@+-]{0,128}$/, "A profile name has letters, digits and . _ @ + -") }).strict(),
]);
export type CredentialSource = z.infer<typeof credentialSourceSchema>;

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

export async function credentialsFrom(source: CredentialSource): Promise<AwsCredentials> {
  if (source.kind === "instance-role") return instanceRoleCredentials();
  if (source.kind === "profile") return awsProfileCredentials(source.name);
  const keys = awsAccountCredentials(source.accountId);
  return { accessKeyId: keys.AWS_ACCESS_KEY_ID, secretAccessKey: keys.AWS_SECRET_ACCESS_KEY, sessionToken: keys.AWS_SESSION_TOKEN };
}
