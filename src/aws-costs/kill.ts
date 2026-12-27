// The kill switch of an account takes away what its service lets people and programs in with: of AWS the IAM users, with their
// access keys and passwords, of OpenAI the API keys. Only somebody who asks for it uses it (../server/aws-cost-kill.ts). What
// Joint Bob itself gets in with stays, and so does whom the person wants to keep.
import { mapWithConcurrency } from "../concurrency.js";
import { callerIdentity } from "./access.js";
import { awsClient, AwsError, worthRetrying, type AwsClient } from "./aws-client.js";
import { serviceOf, type AccountSettings, type Service } from "./config.js";
import { adminKeyFrom, baseOf, credentialsFrom, type CredentialSource } from "./credentials.js";
import { dayOf } from "./days.js";
import { organizationBehind } from "./openai.js";
import { openAiClient, OpenAiError } from "./openai-client.js";
import { isSameKey, readKeys } from "./openai-keys.js";
import type { TrailRecord } from "./trail.js";
import { xmlAt, xmlList, xmlText, type XmlNode } from "./xml.js";

/** Somebody or something that has access. */
export interface Target { /** By which it is taken away. */ id: string; name: string; detail: string; /** Why it stays; null when it goes. */ kept: string | null }
/** Everybody and everything that has access, and the names on the person's list that are nobody's. */
export interface Listing { targets: Target[]; strangers: string[] }

/** The kill switch of an account, with the credentials it is used with. */
export interface KillSwitch {
  list(): Promise<Listing>;
  /** What its credentials may not do of what it takes. */
  missing(): Promise<string[]>;
  /** Takes access away, and says of each how that went. */
  remove(targets: Target[], done: (target: Target, error: string | null) => void): Promise<void>;
}

type Followed = Pick<AccountSettings, "name" | "service" | "credentials" | "members" | "kill">;
/** What the switch gets in with. */
export const killCredentials = ({ credentials, kill }: Pick<Followed, "credentials" | "kill">): CredentialSource => kill?.credentials ?? credentials;

/** What was found, with everything it can be called on the person's list, and whether Joint Bob itself gets in with it. */
interface Found extends Omit<Target, "kept"> { names: string[]; inUse: boolean }

/** Says of each whether it stays. */
function sorted({ kill }: Followed, found: Found[]): Listing {
  const isMeant = (kept: string, { names }: Pick<Found, "names">): boolean => names.some((name) => name.toLowerCase() === kept.toLowerCase());
  return {
    targets: found.map(({ names, inUse, ...target }) => ({ ...target, kept: inUse ? "Joint Bob gets in with it" : kill!.keep.some((kept) => isMeant(kept, { names })) ? "On the list of those that stay" : null })),
    strangers: kill!.keep.filter((kept) => !found.some((item) => isMeant(kept, item))),
  };
}

// ---- AWS: the IAM users ----

/** Something a user has, all of which has to go before the user can: how it is listed, and how one of it is taken away. */
interface Part { list: string; items: string; /** Its name in the list; the list has only names without one. */ field?: string; remove: string; /** What its name is asked for as. */ as: string }
/** What lets somebody in. A password has no list. */
const WAYS_IN: Part[] = [
  { list: "ListAccessKeys", items: "AccessKeyMetadata", field: "AccessKeyId", remove: "DeleteAccessKey", as: "AccessKeyId" },
  { list: "ListServiceSpecificCredentials", items: "ServiceSpecificCredentials", field: "ServiceSpecificCredentialId", remove: "DeleteServiceSpecificCredential", as: "ServiceSpecificCredentialId" },
  { list: "ListSigningCertificates", items: "Certificates", field: "CertificateId", remove: "DeleteSigningCertificate", as: "CertificateId" },
  { list: "ListSSHPublicKeys", items: "SSHPublicKeys", field: "SSHPublicKeyId", remove: "DeleteSSHPublicKey", as: "SSHPublicKeyId" },
];
const THE_REST: Part[] = [
  { list: "ListAttachedUserPolicies", items: "AttachedPolicies", field: "PolicyArn", remove: "DetachUserPolicy", as: "PolicyArn" },
  { list: "ListUserPolicies", items: "PolicyNames", remove: "DeleteUserPolicy", as: "PolicyName" },
  { list: "ListGroupsForUser", items: "Groups", field: "GroupName", remove: "RemoveUserFromGroup", as: "GroupName" },
  { list: "ListMFADevices", items: "MFADevices", field: "SerialNumber", remove: "DeactivateMFADevice", as: "SerialNumber" },
];
const PARTS = [...WAYS_IN, ...THE_REST];

/** What the switch needs besides what the account is read with. Whoever has these rights can delete every user, so they are best given to credentials of their own. */
export const KILL_POLICY = {
  Version: "2012-10-17",
  Statement: [{ Sid: "JointBobKillSwitch", Effect: "Allow", Action: ["DeleteLoginProfile", "DeleteUser", "DeleteVirtualMFADevice", "ListUsers", ...PARTS.flatMap(({ list, remove }) => [list, remove])].sort().map((action) => `iam:${action}`), Resource: "*" }],
};

const iam = (aws: AwsClient, action: string, asked: Record<string, string>): Promise<XmlNode> => aws.query("iam", "us-east-1", action, "2010-05-08", asked);

/** Everything in a list, page after page. */
async function listed(aws: AwsClient, action: string, items: string, asked: Record<string, string> = {}): Promise<XmlNode[]> {
  const found: XmlNode[] = [];
  let marker = "";
  do {
    const answer = xmlAt(await iam(aws, action, { ...asked, ...(marker ? { Marker: marker } : {}) }), `${action}Result`)!;
    found.push(...xmlList(answer, items));
    marker = xmlText(answer, "IsTruncated") === "true" ? xmlText(answer, "Marker") : "";
  } while (marker);
  return found;
}

/** What somebody else deleted in the meantime is gone as well. */
async function unlessGone(work: Promise<unknown>): Promise<void> {
  try { await work; } catch (error) { if (!(error instanceof AwsError) || error.code !== "NoSuchEntity") throw error; }
}

/** Takes something away from a user, all of it. */
async function takeAll(aws: AwsClient, user: string, { list, items, field, remove, as }: Part): Promise<void> {
  for (const item of await listed(aws, list, items, { UserName: user })) {
    const name = field ? xmlText(item, field) : item.text;
    await unlessGone(iam(aws, remove, { UserName: user, [as]: name }));
    // A second factor that is an app is a thing of its own. A hardware one belongs to whoever holds it.
    if (list === "ListMFADevices" && name.includes(":mfa/")) await unlessGone(iam(aws, "DeleteVirtualMFADevice", { SerialNumber: name }));
  }
}

/** The names of the users of an account that some credentials belong to, those that take a role included. Credentials that nobody gets in with any more have nobody to keep. */
async function usersBehind(sources: CredentialSource[], account: string): Promise<string[]> {
  const names = await Promise.all([...new Map(sources.map((source) => [JSON.stringify(baseOf(source)), baseOf(source)])).values()].map(async (source) => {
    try { return new RegExp(`:iam::${account}:user/(?:.*/)?(.+)$`).exec((await callerIdentity(awsClient(() => credentialsFrom(source)))).arn)?.[1]; }
    catch (error) {
      if (error instanceof AwsError && worthRetrying(error)) throw error;
      return undefined;
    }
  }));
  return names.filter((name) => name !== undefined);
}

/** A name that no user has, to find out what would be refused without doing anything. */
const NOBODY = "joint-bob-kill-switch-test";
/** Of what nobody has, in the form that AWS takes for each. */
const nothingIn = (account: string): Record<string, string> => ({ PolicyArn: "arn:aws:iam::aws:policy/ReadOnlyAccess", SerialNumber: `arn:aws:iam::${account}:mfa/${NOBODY}`, PolicyName: NOBODY, GroupName: NOBODY });
const NO_ID = "JOINTBOBKILLSWITCHTEST0000";
/** Whether an event is such a try. That many of them are refused does not mean that somebody tries out what they may do. */
export const isRightsTest = ({ event, error, refusal, request }: TrailRecord): boolean => event.source === "iam" && error !== null && `${refusal} ${JSON.stringify(request)}`.includes(NOBODY);

/** How many users are looked after at once. IAM takes few requests a second. */
const USERS_AT_ONCE = 8;

function awsSwitch(followed: Followed, account: string, inUse: CredentialSource[]): KillSwitch {
  const aws = awsClient(() => credentialsFrom(killCredentials(followed)));
  return {
    async list() {
      const [users, own] = await Promise.all([listed(aws, "ListUsers", "Users"), usersBehind(inUse, account)]);
      return sorted(followed, users.map((user) => {
        const name = xmlText(user, "UserName"), signedIn = xmlText(user, "PasswordLastUsed");
        return { id: name, name, detail: `created ${xmlText(user, "CreateDate").slice(0, 10)}${signedIn && `, last signed in ${signedIn.slice(0, 10)}`}`, names: [name], inUse: own.includes(name) };
      }));
    },
    async missing() {
      const nothing = nothingIn(account), tries: Array<[action: string, asked: Record<string, string>]> = [
        ...PARTS.flatMap(({ list, remove, as }): Array<[string, Record<string, string>]> => [[list, { UserName: NOBODY }], [remove, { UserName: NOBODY, [as]: nothing[as] ?? NO_ID }]]),
        ["DeleteVirtualMFADevice", { SerialNumber: nothing.SerialNumber }], ["DeleteLoginProfile", { UserName: NOBODY }], ["DeleteUser", { UserName: NOBODY }]];
      // Whoever has the right is told that there is no such user.
      const refused = await mapWithConcurrency(tries, USERS_AT_ONCE, ([action, asked]) => iam(aws, action, asked).then(() => null, (error: AwsError) => error.status === 403 ? `iam:${action}` : null));
      return refused.filter((right) => right !== null).sort();
    },
    async remove(users, done) {
      const errors = new Map<string, string>();
      /** What fails does not keep the rest from being taken. The first reason says most: a user is not deleted while it still has something. */
      const attempt = async (user: string, work: Promise<unknown>): Promise<boolean> => {
        try { await unlessGone(work); return true; }
        catch (error) { errors.set(user, errors.get(user) ?? (error as Error).message); return false; }
      };
      // Everybody is locked out before anybody is deleted, which takes many more requests.
      await mapWithConcurrency(users, USERS_AT_ONCE, async ({ id }) => {
        for (const part of WAYS_IN) await attempt(id, takeAll(aws, id, part));
        await attempt(id, iam(aws, "DeleteLoginProfile", { UserName: id }));
      });
      await mapWithConcurrency(users, USERS_AT_ONCE, async (user) => {
        for (const part of THE_REST) await attempt(user.id, takeAll(aws, user.id, part));
        done(user, await attempt(user.id, iam(aws, "DeleteUser", { UserName: user.id })) ? null : errors.get(user.id)!);
      });
    },
  };
}

// ---- OpenAI: the API keys ----

const KEYS_AT_ONCE = 8;
const ADMIN_KEYS = "/admin_api_keys/";
/** Addresses that no key has, to find out whether deleting one would be refused. */
const NO_KEYS = [`${ADMIN_KEYS}key_jointbobkillswitchtest`, "/projects/proj_jointbobkillswitchtest/api_keys/key_jointbobkillswitchtest"];

/** The admin keys behind some credentials. One that was deleted from Secrets is used by nobody here. */
const keysBehind = (sources: CredentialSource[]): string[] => sources.flatMap((source) => { try { return [adminKeyFrom(source)]; } catch { return []; } });

function openAiSwitch(followed: Followed, inUse: CredentialSource[]): KillSwitch {
  const openAi = openAiClient(() => adminKeyFrom(killCredentials(followed)));
  const removeAll = (targets: Target[], done: (target: Target, error: string | null) => void): Promise<unknown> => mapWithConcurrency(targets, KEYS_AT_ONCE, async (target) => {
    const error = await openAi.remove(target.id).then(() => null, (failure: OpenAiError) => failure.status === 404 ? null : failure.message);
    done(target, error);
  });
  return {
    async list() {
      const own = keysBehind(inUse);
      return sorted(followed, (await readKeys(openAi, followed.members)).map(({ id, name, redacted, owner, project, createdAt }) => ({
        id: project ? `/projects/${project.id}/api_keys/${id}` : `${ADMIN_KEYS}${id}`, name, detail: [project ? `project ${project.name}` : "admin key of the organization", owner, redacted, `created ${dayOf(createdAt)}`].filter(Boolean).join(", "),
        names: [name, id, redacted, owner, project?.name ?? ""], inUse: !project && own.some((value) => isSameKey(redacted, value)),
      })));
    },
    async missing() {
      const answers = await Promise.all(NO_KEYS.map((path) => openAi.remove(path).then(() => null, (error: OpenAiError) => error.status === 401 || error.status === 403 ? error.message : null)));
      return [...new Set(answers.filter((answer) => answer !== null))];
    },
    async remove(keys, done) {
      // With an admin key new keys can be made, so those go first.
      const isAdmin = ({ id }: Target): boolean => id.startsWith(ADMIN_KEYS);
      await removeAll(keys.filter(isAdmin), done);
      await removeAll(keys.filter((key) => !isAdmin(key)), done);
    },
  };
}

/** What the switch of each service takes away, one and many of it, and what that is called. */
export const TAKEN: Record<Service, [one: string, many: string, done: string]> = { aws: ["IAM user", "IAM users", "deleted"], openai: ["API key", "API keys", "revoked"] };

/** Opens the kill switch of an account. `board` are all accounts that are followed together: whatever they are read with stays. Throws when its credentials get into another account than the one that is followed. */
export async function openKillSwitch(followed: Followed, account: string, board: Followed[]): Promise<KillSwitch> {
  const service = serviceOf(followed), inUse = board.filter((other) => serviceOf(other) === service).flatMap((other) => [other.credentials, killCredentials(other)]), credentials = killCredentials(followed);
  const behind = service === "openai" ? await organizationBehind(openAiClient(() => adminKeyFrom(credentials))) : await callerIdentity(awsClient(() => credentialsFrom(credentials)));
  if (behind.id !== account) throw new Error(`The credentials of the kill switch get into ${behind.id}, and not into ${account}, which is followed here`);
  if (service === "aws" && followed.members.length && !followed.members.includes(account)) throw new Error(`Only the bill of other accounts is followed here. The credentials get into ${account}, whose users have nothing to do with that.`);
  return service === "openai" ? openAiSwitch(followed, inUse) : awsSwitch(followed, account, inUse);
}
