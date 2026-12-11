import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { installManagedCodex, managedCodexExecutable, CODEX_VERSION } from "../src/codex-install.js";
import { codexLogins } from "../src/harnesses/codex/login.js";
import { codexModels } from "../src/harnesses/codex/runtime.js";
import { save, settingsDatabase, value } from "../src/settings-store.js";

const shim = `#!/bin/sh
while [ "$1" != --prefix ]; do shift; done
shift
install="$1"
shift
[ "$1" = '@openai/codex@${CODEX_VERSION}' ] || exit 6
mkdir -p "$install/node_modules/.bin"
cp "$CODEX_FIXTURE" "$install/node_modules/.bin/codex"
chmod +x "$install/node_modules/.bin/codex"
`;
const fixture = `#!${process.execPath}
if (process.argv[2] === '--version') { console.log('codex-cli ${CODEX_VERSION}'); process.exit(0); }
if (!require('node:fs').existsSync(process.env.CODEX_HOME)) process.exit(1);
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const req=JSON.parse(line);
  if (req.method==='initialize') console.log(JSON.stringify({id:req.id,result:{}}));
  if (req.method==='account/read') console.log(JSON.stringify({id:req.id,result:{account:null,requiresOpenaiAuth:true}}));
  if (req.method==='account/login/start') console.log(JSON.stringify({id:req.id,result:{type:'chatgptDeviceCode',loginId:'fixture',verificationUrl:'https://auth.openai.com/codex/device',userCode:'CODE-TEST'}}));
  if (req.method==='account/login/cancel') console.log(JSON.stringify({id:req.id,result:{status:'canceled'}}));
});
`;

test("managed Codex verifies its App Server before replacing an app-owned installation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-codex-install-"));
  const npm = path.join(root, "npm");
  const native = path.join(root, "fixture");
  const executable = managedCodexExecutable();
  const oldPath = process.env.PATH;
  const key = "codex.configPath";
  const previous = value(key);
  const codexHome = path.join(root, "fresh", "auth");
  try {
    save(settingsDatabase(), key, codexHome);
    process.env.PATH = `${root}${path.delimiter}${oldPath}`;
    await writeFile(npm, shim.replace("$CODEX_FIXTURE", native), { mode: 0o755 });
    await mkdir(path.dirname(executable), { recursive: true });
    await writeFile(executable, "previous installation");
    await chmod(executable, 0o755);
    await writeFile(native, "#!/bin/sh\nexit 1\n");
    await assert.rejects(installManagedCodex());
    assert.equal(await readFile(executable, "utf8"), "previous installation");
    await writeFile(native, fixture);
    await installManagedCodex();
    assert.equal(await readFile(executable, "utf8"), fixture);
    assert.deepEqual(await codexModels(), []);
    assert.equal((await stat(codexHome)).mode & 0o777, 0o700);
    await writeFile(executable, "#!/bin/sh\nexit 1\n");
    assert.deepEqual(await codexModels(), [], "a crashed Codex must not break other engines' picker");
    await assert.rejects(codexModels(true), /Codex app server exited \(1\)/);
    await rm(codexHome, { recursive: true });
    await rm(path.dirname(path.dirname(path.dirname(executable))), { recursive: true });
    const firstSignIn = await codexLogins.start("fixture-owner");
    assert.match(firstSignIn.message, /Installing Codex/);
    let status;
    for (let attempt = 0; attempt < 100; attempt++) {
      status = codexLogins.status("fixture-owner");
      if (status?.userCode || status?.state !== "waiting") break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(status?.userCode, "CODE-TEST");
    await codexLogins.cancel("fixture-owner");
  } finally {
    process.env.PATH = oldPath;
    save(settingsDatabase(), key, previous);
    await rm(root, { recursive: true, force: true });
  }
});
