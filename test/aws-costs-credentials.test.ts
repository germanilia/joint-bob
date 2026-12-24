// Credentials that are not an account's own key: a role that is taken with others, and the profiles of the machine.
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import { credentialsFrom, machineProfiles, type CredentialSource } from "../src/aws-costs/credentials.js";
import { saveSecretAccount } from "../src/secrets.js";
import { account, MINUTE, NOW, startBoard } from "./aws-costs-board.js";

type Role = Extract<CredentialSource, { kind: "role" }>;
const shop = () => account({ keys: { ASIA111122223333: account().keys.ASIA111122223333, AKIASHOP: {} } }), build = account({ id: "777788889999" }), lab = account({ id: "999900001111" });
lab.roles[0].externalId = "our-word";

test("a role is taken with the credentials it is under and with its external ID, and kept until five minutes before it expires", async () => {
  const { fake } = await startBoard(NOW, [shop(), build, lab]), { id: accountId } = await saveSecretAccount({ label: "Shop", provider: "aws", variables: Object.entries({ AWS_ACCESS_KEY_ID: "AKIASHOP", AWS_SECRET_ACCESS_KEY: "secret" }).map(([name, value]) => ({ name, kind: "value", value })) });
  const role = ({ roles: [{ arn }] }: typeof build, externalId = "", base: Role["base"] = { kind: "account", accountId }): Role => ({ kind: "role", roleArn: arn, externalId, base });
  const from = fake.requests.length, taken = () => fake.requests.slice(from).map(({ service, action, key, body }) => [`${service}:${action}`, key, body.RoleArn, body.ExternalId, body.RoleSessionName, body.DurationSeconds]);
  const asked = (id: string, word?: string) => ["sts:AssumeRole", "AKIASHOP", `arn:aws:iam::${id}:role/joint-bob`, word, "joint-bob", "3600"];
  assert.deepEqual(await credentialsFrom(role(build)), { accessKeyId: "ASIA777788889999", secretAccessKey: "secret", sessionToken: build.roles[0].token });
  assert.equal((await credentialsFrom(role(lab, "our-word"))).accessKeyId, "ASIA999900001111");
  assert.deepEqual(taken(), [asked(build.id), asked(lab.id, "our-word")]);
  mock.timers.tick(54 * MINUTE);
  await credentialsFrom(role(build));
  assert.equal(taken().length, 2, "it is still good");
  mock.timers.tick(2 * MINUTE);
  await credentialsFrom(role(build));
  assert.deepEqual(taken().slice(2), [asked(build.id)]);
  // The same role under other credentials is another one, and one that is refused is asked for again.
  await credentialsFrom(role(build, "", { kind: "instance-role" }));
  for (const word of ["", "their-word"]) await assert.rejects(credentialsFrom(role(lab, word)), /^AwsError: User: arn:aws:iam::111122223333:role\/joint-bob is not authorized to perform: sts:AssumeRole on resource: arn:aws:iam::999900001111:role\/joint-bob$/);
  assert.deepEqual(taken().slice(3).map(([, key, , word]) => [key, word]), [["ASIA111122223333", undefined], ["AKIASHOP", undefined], ["AKIASHOP", "their-word"]]);
});

test("a role that cannot be taken is told on its account, and the others are read", async () => {
  const { settings, change, ids: [, id], view } = await startBoard(NOW, [shop(), lab]), errors = () => view().accounts.map(({ check }) => check!.error);
  assert.deepEqual(errors(), [null, null]);
  await change(id, { credentials: { ...settings().accounts[1].credentials as Role, externalId: "their-word" } });
  const [first, second] = errors();
  assert.equal(first, null);
  assert.match(second!, /is not authorized to perform: sts:AssumeRole on resource: arn:aws:iam::999900001111:role\/joint-bob/);
});

test("the machine's profiles are those of both files of the AWS command line tool, wherever they are", async () => {
  assert.deepEqual(await machineProfiles(), [], "a machine without them");
  const folder = await mkdtemp(path.join(os.tmpdir(), "joint-bob-aws-profiles-")), [config, keys] = [path.join(folder, "config"), path.join(folder, "credentials")];
  await writeFile(config, "[default]\nregion = eu-central-1\n\n[profile work]\nsso_session = corp\n[sso-session corp]\nsso_region = us-east-1\n  [ profile build ]\nrole_arn = arn:aws:iam::777788889999:role/[x]\n[services local]\n");
  await writeFile(keys, "[work]\naws_access_key_id = AKIAWORK\n[legacy.prod@eu]\n# [old]\n");
  Object.assign(process.env, { AWS_CONFIG_FILE: config, AWS_SHARED_CREDENTIALS_FILE: keys });
  assert.deepEqual(await machineProfiles(), ["build", "default", "legacy.prod@eu", "work"]);
  delete process.env.AWS_CONFIG_FILE;
  assert.deepEqual(await machineProfiles(), ["legacy.prod@eu", "work"]);
});
