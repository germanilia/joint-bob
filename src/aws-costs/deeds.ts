// Things done in AWS that are rare and worth a word: protection switched off, something opened to everyone, rights given
// away, a database copied or handed out. Each is read from what CloudTrail says was asked for. AWS writes field names in
// more than one way ("fromPort", "FromPort") and nests them differently in each service, so a field is looked for by its name.
import type { Severity, SuspicionKind } from "./config.js";
import { INSTANT_PREFIX } from "./instant.js";
import type { TrailRecord } from "./trail.js";

type Fields = Record<string, unknown>;
const keyIn = (value: object, name: string): string | undefined => Object.keys(value).find((key) => key.toLowerCase() === name.toLowerCase());

/** Every object in what was asked that has a field, the outermost first. */
function having(value: unknown, name: string): Fields[] {
  if (typeof value !== "object" || value === null) return [];
  return [...(keyIn(value, name) ? [value as Fields] : []), ...Object.values(value).flatMap((inner) => having(inner, name))];
}
/** The first field of that name. */
export function fieldOf(value: unknown, name: string): unknown {
  const [owner] = having(value, name);
  return owner && owner[keyIn(owner, name)!];
}
export function textOf(value: unknown, ...names: string[]): string {
  return names.map((name) => fieldOf(value, name)).find((found): found is string => typeof found === "string" && found !== "") ?? "";
}
const has = (value: unknown, text: string): boolean => (JSON.stringify(value) ?? "").includes(text);

/** What it is and how bad, the words that follow the name of whoever did it, and what it means where that is not plain. Null when there is nothing to say about it. */
export type Deed = [kind: SuspicionKind, severity: Severity, words: string, means?: string] | null;
type Look = (request: unknown, own: string[]) => Deed;

const did = (kind: SuspicionKind, severity: Severity, words: string, ...names: string[]): Look => (request) => [kind, severity, [words, textOf(request, ...names)].filter(Boolean).join(" ")];
const switchedOff = (words: string, ...names: string[]): Look => did("protection", "high", words, ...names);

// ---- policies ----

interface Statement { Effect?: string; Action?: string | string[]; Resource?: string | string[]; Principal?: unknown; Condition?: unknown }

/** What a policy allows. CloudTrail has it as text in one service and as an object in another; what cannot be read allows nothing here. */
function allowedBy(policy: unknown): Statement[] {
  let document = policy;
  if (typeof policy === "string") try { document = JSON.parse(policy); } catch { return []; }
  const statements = ((document ?? {}) as { Statement?: Statement | Statement[] }).Statement ?? [];
  return (Array.isArray(statements) ? statements : [statements]).filter((statement) => statement.Effect === "Allow");
}
const everything = (value: string | string[] | undefined): boolean => [value].flat().some((item) => item === "*" || item === "*:*");
const isAdmin = (policy: unknown): boolean => allowedBy(policy).some((statement) => everything(statement.Action) && everything(statement.Resource));
const forEveryone = ({ Principal, Condition }: Statement): boolean => !Condition && (Principal === "*" || has(Principal, '"*"'));

const ADMIN_POLICY = /\/(AdministratorAccess|IAMFullAccess)$/;
const gaveRights: Look = (request) => ADMIN_POLICY.test(textOf(request, "policyArn")) || isAdmin(fieldOf(request, "policyDocument"))
  ? ["identity", "high", `gave administrator rights to ${textOf(request, "userName", "roleName", "groupName", "policyName", "policyArn")}`] : null;

const accountsIn = (value: unknown, own: string[]): string[] => [...new Set([...(JSON.stringify(value) ?? "").matchAll(/\b\d{12}\b/g)].map(([id]) => id))].filter((id) => !own.includes(id));

/** Credentials that let somebody in without a role: for the models of Bedrock, or for one of the few services that have a password of their own. */
const serviceCredential: Look = (request) => {
  const service = textOf(request, "serviceName").replace(".amazonaws.com", ""), user = textOf(request, "userName");
  return service === "bedrock" ? ["identity", "high", `created a Bedrock API key for ${user}`, "Whoever has it can use the models of this account, at its cost."] : ["identity", "medium", `created credentials for ${service} for ${user}`];
};

/** Who may take a role. */
const trust: Look = (request, own) => {
  const allowed = allowedBy(fieldOf(request, "assumeRolePolicyDocument") ?? fieldOf(request, "policyDocument")), role = textOf(request, "roleName"), others = accountsIn(allowed.map((statement) => statement.Principal), own);
  if (allowed.some(forEveryone)) return ["identity", "high", `let everyone take the role ${role}`];
  return others.length ? ["identity", "medium", `let AWS account ${others.join(", ")} take the role ${role}`] : null;
};

// ---- open to the internet ----

/** Ports of remote control, databases and administration. A website (80, 443) is meant to be open. */
const CLOSED_PORTS: Record<number, string> = { 22: "SSH", 23: "Telnet", 445: "file sharing", 1433: "SQL Server", 1521: "Oracle", 2379: "etcd", 3306: "MySQL", 3389: "Remote Desktop", 5432: "PostgreSQL", 5439: "Redshift", 5601: "Kibana", 6379: "Redis", 9092: "Kafka", 9200: "Elasticsearch", 11211: "Memcached", 27017: "MongoDB" };
const MANY_PORTS = 1000;

/** The rules of a firewall that let the whole internet in where nobody should be let in. */
const openedPorts: Look = (request) => {
  const open = having(request, "ipProtocol").filter((rule) => has(rule, '"0.0.0.0/0"') || has(rule, '"::/0"')).flatMap((rule) => {
    const from = Number(fieldOf(rule, "fromPort") ?? -1), to = Number(fieldOf(rule, "toPort") ?? -1);
    if (from < 0 || to - from >= MANY_PORTS) return [String(fieldOf(rule, "ipProtocol")) === "icmp" ? "" : "nearly every port"];
    return Object.entries(CLOSED_PORTS).filter(([port]) => Number(port) >= from && Number(port) <= to).map(([port, name]) => `${name} (${port})`);
  }).filter(Boolean);
  return open.length ? ["public", "high", `opened ${[...new Set(open)].join(", ")} to the whole internet in ${textOf(request, "groupId", "groupName") || "a security group"}`] : null;
};

/** A snapshot or an image that others may use. */
const shared = (what: string, kind: SuspicionKind, name: string, field: string): Look => (request, own) => {
  const added = fieldOf(request, "valuesToAdd") ?? fieldOf(fieldOf(request, field), "add"), others = accountsIn(added, own);
  if (has(added, '"all"')) return ["public", "high", `gave everyone the ${what} ${textOf(request, name)}`];
  return others.length ? [kind, "high", `gave AWS account ${others.join(", ")} the ${what} ${textOf(request, name)}`] : null;
};

const databaseSettings: Look = (request) => {
  const database = textOf(request, "dBInstanceIdentifier", "dBClusterIdentifier");
  if (fieldOf(request, "publiclyAccessible") === true) return ["public", "medium", `made the database ${database} reachable from the internet`];
  return fieldOf(request, "masterUserPassword") === undefined ? null : ["database", "medium", `changed the master password of the database ${database}`];
};
const deletedDatabase: Look = (request) => fieldOf(request, "skipFinalSnapshot") === true ? ["database", "medium", `deleted the database ${textOf(request, "dBInstanceIdentifier", "dBClusterIdentifier")} without a last snapshot`] : null;
const copiedDatabase = did("database", "medium", "made a copy of a database from its backup:", "dBSnapshotIdentifier", "snapshotIdentifier", "sourceDBInstanceIdentifier", "sourceDBClusterIdentifier");

const publicBucket: Look = (request) => allowedBy(fieldOf(request, "bucketPolicy")).some(forEveryone) ? ["public", "medium", `let everyone into the bucket ${textOf(request, "bucketName")}`] : null;
const publicAcl: Look = (request) => has(request, "AllUsers") || has(request, "public-read") ? ["public", "high", `let everyone into the bucket ${textOf(request, "bucketName")}`] : null;
const guardRemoved: Look = (request) => ["public", "medium", `removed what keeps ${textOf(request, "bucketName") ? `the bucket ${textOf(request, "bucketName")}` : "the account's buckets"} from being public`];
const guardChanged: Look = (request, own) => having(request, "BlockPublicPolicy").some((rules) => Object.values(rules).includes(false)) ? guardRemoved(request, own) : null;
const publicFunction: Look = (request) => textOf(request, "authType") === "NONE" || textOf(request, "principal") === "*" ? ["public", "medium", `let everyone call the function ${textOf(request, "functionName")}`] : null;

/** Whoever takes these away wants to act unseen for the next minutes. */
const blinded: Look = (request) => has(request, INSTANT_PREFIX) ? ["protection", "high", "took away what brings Joint Bob the events of this account"] : null;

const LOOKS: Record<string, Look> = {
  "events:DeleteRule": blinded, "events:DisableRule": blinded, "events:RemoveTargets": blinded, "sqs:DeleteQueue": blinded, "sqs:PurgeQueue": blinded,
  "cloudtrail:StopLogging": switchedOff("stopped the CloudTrail trail", "name"), "cloudtrail:DeleteTrail": switchedOff("deleted the CloudTrail trail", "name"),
  "guardduty:DeleteDetector": switchedOff("switched off GuardDuty"), "guardduty:UpdateDetector": (request, own) => fieldOf(request, "enable") === false ? switchedOff("switched off GuardDuty")(request, own) : null,
  "guardduty:DisassociateFromAdministratorAccount": switchedOff("took this account out of the company's GuardDuty"), "securityhub:DisableSecurityHub": switchedOff("switched off Security Hub"),
  "config:StopConfigurationRecorder": switchedOff("stopped AWS Config"), "config:DeleteConfigurationRecorder": switchedOff("stopped AWS Config"), "ec2:DeleteFlowLogs": switchedOff("deleted the network's flow logs"),
  "kms:ScheduleKeyDeletion": switchedOff("set the encryption key to be deleted:", "keyId"), "kms:DisableKey": switchedOff("disabled the encryption key", "keyId"),
  "backup:DeleteBackupVault": switchedOff("deleted the backup vault", "backupVaultName"), "backup:DeleteRecoveryPoint": switchedOff("deleted a backup:", "recoveryPointArn"), "organizations:LeaveOrganization": switchedOff("took this account out of its organization"),

  "iam:CreateUser": did("identity", "medium", "created the user", "userName"), "sso-directory:CreateUser": did("identity", "medium", "created the user", "userName", "userId"), "identitystore:CreateUser": did("identity", "medium", "created the user", "userName"),
  "iam:CreateAccessKey": (request, own) => did("identity", "medium", `created an access key for ${textOf(request, "userName") || "themselves"}`)(request, own),
  "iam:CreateLoginProfile": did("identity", "medium", "gave a console password to", "userName"), "iam:UpdateLoginProfile": did("identity", "medium", "changed the console password of", "userName"),
  "iam:DeactivateMFADevice": did("identity", "medium", "removed the second sign-in factor of", "userName"), "iam:CreateSAMLProvider": did("identity", "medium", "let another sign-in service in:", "name"), "iam:CreateOpenIDConnectProvider": did("identity", "medium", "let another sign-in service in:", "url"),
  "iam:AttachUserPolicy": gaveRights, "iam:AttachRolePolicy": gaveRights, "iam:AttachGroupPolicy": gaveRights, "iam:PutUserPolicy": gaveRights, "iam:PutRolePolicy": gaveRights, "iam:PutGroupPolicy": gaveRights, "iam:CreatePolicyVersion": gaveRights,
  "iam:CreateRole": (request, own) => trust(request, own) ?? did("identity", "medium", "created the role", "roleName")(request, own), "iam:UpdateAssumeRolePolicy": trust,
  "iam:CreateServiceSpecificCredential": serviceCredential, "rolesanywhere:CreateTrustAnchor": did("identity", "medium", "let machines with a certificate take roles:", "name"),

  "rds:ModifyDBSnapshotAttribute": shared("database snapshot", "database", "dBSnapshotIdentifier", "valuesToAdd"), "rds:ModifyDBClusterSnapshotAttribute": shared("database snapshot", "database", "dBClusterSnapshotIdentifier", "valuesToAdd"),
  "rds:StartExportTask": did("database", "medium", "exports a database snapshot to a bucket:", "sourceArn"), "rds:CreateDBInstance": (request, own) => fieldOf(request, "publiclyAccessible") === true ? databaseSettings(request, own) : null, "rds:ModifyDBInstance": databaseSettings, "rds:ModifyDBCluster": databaseSettings,
  "rds:RestoreDBInstanceFromDBSnapshot": copiedDatabase, "rds:RestoreDBClusterFromSnapshot": copiedDatabase, "rds:RestoreDBInstanceToPointInTime": copiedDatabase, "rds:RestoreDBClusterToPointInTime": copiedDatabase,
  "rds:DeleteDBInstance": deletedDatabase, "rds:DeleteDBCluster": deletedDatabase, "redshift:AuthorizeSnapshotAccess": did("database", "high", "gave another AWS account the Redshift snapshot", "snapshotIdentifier"),
  "dynamodb:DeleteTable": did("database", "medium", "deleted the table", "tableName"), "dynamodb:ExportTableToPointInTime": did("database", "medium", "exports a whole table to a bucket:", "tableArn"),

  "ec2:AuthorizeSecurityGroupIngress": openedPorts, "ec2:ModifySecurityGroupRules": openedPorts, "ec2:ModifySnapshotAttribute": shared("disk snapshot", "public", "snapshotId", "createVolumePermission"), "ec2:ModifyImageAttribute": shared("machine image", "public", "imageId", "launchPermission"),
  "s3:PutBucketPolicy": publicBucket, "s3:PutBucketAcl": publicAcl, "s3:DeleteBucketPublicAccessBlock": guardRemoved, "s3:DeleteAccountPublicAccessBlock": guardRemoved, "s3:PutBucketPublicAccessBlock": guardChanged, "s3:PutAccountPublicAccessBlock": guardChanged,
  "lambda:AddPermission20150331v2": publicFunction, "lambda:CreateFunctionUrlConfig": publicFunction, "lambda:UpdateFunctionUrlConfig": publicFunction,
};

/** What a rare thing is called in the habits of whoever did it. */
export const deedName = ({ event: { source, name } }: TrailRecord): string | null => LOOKS[`${source}:${name}`] ? `${source}:${name}` : null;

/** What there is to say about an event. `own` are the accounts of this company. */
export function deedOf(record: TrailRecord, own: string[]): Deed {
  const { event: { source, name }, request } = record;
  return LOOKS[`${source}:${name}`]?.(request, own) ?? null;
}

/** New users, keys and passwords: many at once are a sign, whoever makes them. */
export const NEW_IDENTITY = new Set(["iam:CreateUser", "iam:CreateAccessKey", "iam:CreateLoginProfile", "iam:CreateServiceSpecificCredential", "sso-directory:CreateUser", "identitystore:CreateUser"]);
export const NEW_ROLE = "iam:CreateRole";
