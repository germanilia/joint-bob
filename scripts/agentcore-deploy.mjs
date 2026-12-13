#!/usr/bin/env node
// Builds the AgentCore executor image and, unless --image-only, publishes it as an AgentCore Runtime for Joint Bob
// automations. Uses the AWS credentials in the environment (AWS_PROFILE or keys), and writes <data dir>/agentcore.json.
//
//   node scripts/agentcore-deploy.mjs --image-only              build joint-bob-agentcore-executor:dev for local tests
//   node scripts/agentcore-deploy.mjs --region us-east-1        ECR repo, role, runtime, config file
//   node scripts/agentcore-deploy.mjs --region us-east-1 --account-id <joint bob secret account id>
//   node scripts/agentcore-deploy.mjs --teardown --region us-east-1   delete the runtime, role and ECR repo
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NAME = "joint_bob_automations";
const REPO = "joint-bob-agentcore-executor";
const ROLE = "JointBobAgentCoreExecutor";

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const option = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : undefined);
const region = option("region") ?? process.env.AWS_REGION ?? "us-east-1";

const run = (command, args, options = {}) => (execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options }) ?? "").trim();
const aws = (...args) => run("aws", [...args, "--region", region, "--output", "json"], { stdio: ["ignore", "pipe", "pipe"] });
const awsJson = (...args) => JSON.parse(aws(...args));
const awsIfMissing = (args, missing) => { try { return aws(...args); } catch (error) { if (String(error.stderr ?? error.message).includes(missing)) return undefined; throw error; } };

/** Exactly what the image carries: only the executor's own files, so the tag changes only when agentcore/ changes. */
const IMAGE_INPUTS = ["Dockerfile", "idle.mjs", "install-harnesses.mjs", "executor/package.json", "executor/server.mjs"];
function imageTag() {
  const hash = createHash("sha256");
  for (const file of IMAGE_INPUTS) { hash.update(file); hash.update(readFileSync(path.join(root, "agentcore", file))); }
  return `jb-${hash.digest("hex").slice(0, 12)}`;
}

function buildImage(tag, platform) {
  const stage = mkdtempSync(path.join(os.tmpdir(), "jb-agentcore-stage."));
  try {
    cpSync(path.join(root, "agentcore/Dockerfile"), path.join(stage, "Dockerfile"));
    cpSync(path.join(root, "agentcore/executor/package.json"), path.join(stage, "package.json"));
    cpSync(path.join(root, "agentcore/executor/server.mjs"), path.join(stage, "server.mjs"));
    cpSync(path.join(root, "agentcore/idle.mjs"), path.join(stage, "idle.mjs"));
    cpSync(path.join(root, "agentcore/install-harnesses.mjs"), path.join(stage, "install-harnesses.mjs"));
    run("docker", ["build", ...(platform ? ["--platform", platform] : []), "-t", tag, stage], { stdio: "inherit" });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (flag("image-only")) {
  buildImage("joint-bob-agentcore-executor:dev");
  process.exit(0);
}

const account = awsJson("sts", "get-caller-identity").Account;
const registry = `${account}.dkr.ecr.${region}.amazonaws.com`;
// The tag is the hash of the image's inputs: ECR already holding it means nothing changed, so nothing is built.
const tag = imageTag();
const latest = `${registry}/${REPO}:latest`;
const image = `${registry}/${REPO}:${tag}`;
const roleArn = `arn:aws:iam::${account}:role/${ROLE}`;
const runtimeId = () => awsJson("bedrock-agentcore-control", "list-agent-runtimes").agentRuntimes.find((item) => item.agentRuntimeName === NAME)?.agentRuntimeId;

if (flag("teardown")) {
  const id = runtimeId();
  if (id) aws("bedrock-agentcore-control", "delete-agent-runtime", "--agent-runtime-id", id);
  awsIfMissing(["ecr", "delete-repository", "--repository-name", REPO, "--force"], "RepositoryNotFoundException");
  awsIfMissing(["iam", "delete-role-policy", "--role-name", ROLE, "--policy-name", "executor"], "NoSuchEntity");
  awsIfMissing(["iam", "delete-role", "--role-name", ROLE], "NoSuchEntity");
  console.log("Removed the runtime, role and image repository. agentcore.json is left for you to delete.");
  process.exit(0);
}

// The image: ECR repository, then a build for AgentCore's arm64 and a push — only when this exact image is missing.
awsIfMissing(["ecr", "describe-repositories", "--repository-names", REPO], "RepositoryNotFoundException") ?? aws("ecr", "create-repository", "--repository-name", REPO);
// Each push leaves the previous image untagged; those only cost storage, so they expire after a day.
aws("ecr", "put-lifecycle-policy", "--repository-name", REPO, "--lifecycle-policy-text", JSON.stringify({ rules: [{ rulePriority: 1, description: "expire untagged", selection: { tagStatus: "untagged", countType: "sinceImagePushed", countUnit: "days", countNumber: 1 }, action: { type: "expire" } }] }));
try {
  aws("ecr", "describe-images", "--repository-name", REPO, "--image-ids", `imageTag=${tag}`);
  console.log(`Image ${tag} is already in ECR; nothing to build`);
} catch {
  const password = run("aws", ["ecr", "get-login-password", "--region", region]);
  // A throwaway Docker config with its own file-backed credential helper keeps the registry login out of the machine's keychain.
  const dockerConfig = mkdtempSync(path.join(os.tmpdir(), "jb-docker-config."));
  const helper = path.join(dockerConfig, "docker-credential-jbfile");
  writeFileSync(helper, `#!/usr/bin/env node
const fs = require("fs"), file = ${JSON.stringify(path.join(dockerConfig, "creds.json"))};
const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
let input = ""; process.stdin.on("data", (d) => input += d).on("end", () => {
  const store = read(), command = process.argv[2];
  if (command === "store") { const v = JSON.parse(input); store[v.ServerURL] = v; fs.writeFileSync(file, JSON.stringify(store), { mode: 0o600 }); }
  else if (command === "get") { const v = store[input.trim()]; if (!v) { console.log("credentials not found in native keychain"); process.exit(1); } console.log(JSON.stringify({ Username: v.Username, Secret: v.Secret })); }
  else if (command === "list") console.log(JSON.stringify(Object.fromEntries(Object.keys(store).map((k) => [k, store[k].Username]))));
});
`, { mode: 0o755 });
  writeFileSync(path.join(dockerConfig, "config.json"), JSON.stringify({ auths: {}, credsStore: "jbfile" }));
  const dockerEnv = { ...process.env, DOCKER_CONFIG: dockerConfig, PATH: `${dockerConfig}:${process.env.PATH}` };
  try {
    run("docker", ["login", "--username", "AWS", "--password-stdin", registry], { input: password, stdio: ["pipe", "pipe", "inherit"], env: dockerEnv });
    buildImage(image, "linux/arm64");
    run("docker", ["tag", image, latest]);
    run("docker", ["push", image], { stdio: "inherit", env: dockerEnv });
    run("docker", ["push", latest], { stdio: "inherit", env: dockerEnv });
    console.log(`Pushed ${image}`);
  } finally { rmSync(dockerConfig, { recursive: true, force: true }); }
}

// The role AgentCore runs the container as: pull the image, write logs. It holds no model credentials.
const trust = { Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { Service: "bedrock-agentcore.amazonaws.com" }, Action: "sts:AssumeRole", Condition: { StringEquals: { "aws:SourceAccount": account } } }] };
const policy = { Version: "2012-10-17", Statement: [
  { Effect: "Allow", Action: ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"], Resource: `arn:aws:ecr:${region}:${account}:repository/${REPO}` },
  { Effect: "Allow", Action: "ecr:GetAuthorizationToken", Resource: "*" },
  { Effect: "Allow", Action: ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"], Resource: `arn:aws:logs:${region}:${account}:log-group:/aws/bedrock-agentcore/runtimes/*` },
] };
if (awsIfMissing(["iam", "get-role", "--role-name", ROLE], "NoSuchEntity") === undefined) {
  aws("iam", "create-role", "--role-name", ROLE, "--assume-role-policy-document", JSON.stringify(trust));
  console.log("Created the role. Waiting for it to propagate");
  await new Promise((resolve) => setTimeout(resolve, 15_000));
}
aws("iam", "put-role-policy", "--role-name", ROLE, "--policy-name", "executor", "--policy-document", JSON.stringify(policy));

// The runtime. A run's session lives at most eight hours and is released after 15 idle minutes.
const artifact = `containerConfiguration={containerUri=${image}}`;
const common = ["--agent-runtime-artifact", artifact, "--role-arn", roleArn, "--network-configuration", "networkMode=PUBLIC", "--lifecycle-configuration", "idleRuntimeSessionTimeout=900,maxLifetime=28800"];
const existing = runtimeId();
const runsThisImage = existing ? JSON.stringify(awsJson("bedrock-agentcore-control", "get-agent-runtime", "--agent-runtime-id", existing)).includes(`:${tag}`) : false;
const created = !existing
  ? awsJson("bedrock-agentcore-control", "create-agent-runtime", "--agent-runtime-name", NAME, ...common)
  : runsThisImage
    ? (console.log("The runtime already runs this image"), { agentRuntimeId: existing, agentRuntimeArn: existing })
    : awsJson("bedrock-agentcore-control", "update-agent-runtime", "--agent-runtime-id", existing, ...common);
const arn = created.agentRuntimeArn;
// The runtime's log group appears on its first run; keep its logs for 30 days.
if (awsJson("logs", "describe-log-groups", "--log-group-name-prefix", `/aws/bedrock-agentcore/runtimes/${created.agentRuntimeId}`).logGroups.length) aws("logs", "put-retention-policy", "--log-group-name", `/aws/bedrock-agentcore/runtimes/${created.agentRuntimeId}-DEFAULT`, "--retention-in-days", "30");
for (let attempt = 0; attempt < 60; attempt += 1) {
  const status = awsJson("bedrock-agentcore-control", "get-agent-runtime", "--agent-runtime-id", created.agentRuntimeId).status;
  console.log(`Runtime ${status}`);
  if (status === "READY") break;
  if (status.endsWith("FAILED")) throw new Error(`The runtime did not start: ${status}`);
  await new Promise((resolve) => setTimeout(resolve, 10_000));
}

const dataDir = process.env.JOINT_BOB_DATA_DIR || path.join(os.homedir(), ".joint-bob");
mkdirSync(dataDir, { recursive: true });
const config = { region, runtimeArn: arn, ...(option("account-id") ? { awsAccountId: option("account-id") } : {}) };
writeFileSync(path.join(dataDir, "agentcore.json"), `${JSON.stringify(config, null, 2)}\n`);
console.log(`Ready: ${arn}\nWrote ${path.join(dataDir, "agentcore.json")}`);
