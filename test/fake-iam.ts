// The users of an account, for the stand-in for AWS (fake-aws.ts). They are listed a few at a time, everything a user has must
// be taken away before the user can be, and for a moment after that they can still be listed, all as IAM does it.
import { FakeRefusal } from "./fake-aws-events.js";

/** What a user can have: how it is listed, with the field that names one of it, or only names without a field, and how one of it is taken away. */
const PARTS = {
  keys: { list: "ListAccessKeys", items: "AccessKeyMetadata", field: "AccessKeyId", remove: "DeleteAccessKey", as: "AccessKeyId" },
  apiKeys: { list: "ListServiceSpecificCredentials", items: "ServiceSpecificCredentials", field: "ServiceSpecificCredentialId", remove: "DeleteServiceSpecificCredential", as: "ServiceSpecificCredentialId" },
  certificates: { list: "ListSigningCertificates", items: "Certificates", field: "CertificateId", remove: "DeleteSigningCertificate", as: "CertificateId" },
  sshKeys: { list: "ListSSHPublicKeys", items: "SSHPublicKeys", field: "SSHPublicKeyId", remove: "DeleteSSHPublicKey", as: "SSHPublicKeyId" },
  policies: { list: "ListAttachedUserPolicies", items: "AttachedPolicies", field: "PolicyArn", remove: "DetachUserPolicy", as: "PolicyArn" },
  ownPolicies: { list: "ListUserPolicies", items: "PolicyNames", field: "", remove: "DeleteUserPolicy", as: "PolicyName" },
  groups: { list: "ListGroupsForUser", items: "Groups", field: "GroupName", remove: "RemoveUserFromGroup", as: "GroupName" },
  devices: { list: "ListMFADevices", items: "MFADevices", field: "SerialNumber", remove: "DeactivateMFADevice", as: "SerialNumber" },
};

export interface FakeUser {
  name: string;
  /** Whether they can sign in to the console, and when they did last. */
  password?: boolean;
  signedIn?: string;
  has?: Partial<Record<keyof typeof PARTS, string[]>>;
  /** Somebody who is there from the moment this user is deleted. */
  successor?: FakeUser;
  /** How many more lists have them after they were deleted. */
  listings?: number;
}
export interface FakeUsers {
  users: FakeUser[];
  /** Second factors that are an app and that nobody has. */
  looseDevices: string[];
  /** How many lists still have somebody who was deleted. */
  lateLists: number;
}

const isThere = ({ listings }: FakeUser): boolean => listings === undefined;
export const usersIn = ({ users }: FakeUsers): string[] => users.filter(isThere).map(({ name }) => name);

const PAGE = 2, NOT_FOUND = 404, CONFLICT = 409;
function page(action: string, items: string, entries: string[], marker: string | null): string {
  const from = Number(marker ?? 0), to = from + PAGE, more = entries.length > to;
  return `<${action}Result><${items}>${entries.slice(from, to).map((entry) => `<member>${entry}</member>`).join("")}</${items}><IsTruncated>${more}</IsTruncated>${more ? `<Marker>${to}</Marker>` : ""}</${action}Result>`;
}

function listUsers(account: FakeUsers, marker: string | null): string {
  // Each whole list is one closer to the truth.
  if (!marker) account.users = account.users.filter(({ listings }) => listings !== 0).map((user) => isThere(user) ? user : { ...user, listings: user.listings! - 1 });
  return page("ListUsers", "Users", account.users.map(({ name, signedIn }) => `<Path>/</Path><UserName>${name}</UserName><CreateDate>2025-03-04T10:00:00Z</CreateDate>${signedIn ? `<PasswordLastUsed>${signedIn}T08:00:00Z</PasswordLastUsed>` : ""}`), marker);
}

function deleteUser(account: FakeUsers, user: FakeUser): string {
  const left = [...(user.password ? ["login profile"] : []), ...Object.entries(user.has ?? {}).flatMap(([part, all]) => all.length ? [part] : [])];
  if (left.length) throw new FakeRefusal("DeleteConflict", `Cannot delete entity, must delete ${left.join(", ")} first.`, CONFLICT);
  user.listings = account.lateLists;
  if (user.successor) account.users.push(user.successor);
  return "";
}

function deleteDevice(account: FakeUsers, serial: string): string {
  if (account.users.some(({ has }) => has?.devices?.includes(serial))) throw new FakeRefusal("DeleteConflict", "MFA VirtualDevice in use. Must deactivate first.", CONFLICT);
  if (!account.looseDevices.includes(serial)) throw new FakeRefusal("NoSuchEntity", `VirtualMFADevice with serial number ${serial} doesn't exist.`, NOT_FOUND);
  account.looseDevices = account.looseDevices.filter((known) => known !== serial);
  return "";
}

/** What IAM answers to one action. */
export function fakeIam(account: FakeUsers, action: string, form: URLSearchParams): string {
  const name = form.get("UserName"), marker = form.get("Marker");
  if (action === "ListUsers") return listUsers(account, marker);
  if (action === "DeleteVirtualMFADevice") return deleteDevice(account, form.get("SerialNumber")!);
  const user = account.users.find((item) => isThere(item) && item.name === name);
  if (!user) throw new FakeRefusal("NoSuchEntity", `The user with name ${name} cannot be found.`, NOT_FOUND);
  if (action === "DeleteUser") return deleteUser(account, user);
  if (action === "DeleteLoginProfile") {
    if (!user.password) throw new FakeRefusal("NoSuchEntity", `Login Profile for User ${name} cannot be found.`, NOT_FOUND);
    user.password = false;
    return "";
  }
  const [part, { list, items, field, as }] = Object.entries(PARTS).find(([, known]) => known.list === action || known.remove === action)! as [keyof typeof PARTS, typeof PARTS["keys"]];
  const all = user.has?.[part] ?? [], asked = form.get(as)!;
  if (action === list) return page(action, items, all.map((one) => field ? `<${field}>${one}</${field}>` : one), marker);
  if (!all.includes(asked)) throw new FakeRefusal("NoSuchEntity", `${asked} of ${name} cannot be found.`, NOT_FOUND);
  user.has![part] = all.filter((one) => one !== asked);
  if (part === "devices" && asked.includes(":mfa/")) account.looseDevices.push(asked);
  return "";
}
