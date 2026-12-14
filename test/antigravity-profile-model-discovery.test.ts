import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runAsAccount } from "../src/account-context.js";
import { getClusterNode } from "../src/cluster.js";
import { antigravityProfileHome } from "../src/antigravity-profiles/native.js";
import { antigravityModels, invalidateAntigravityModels } from "../src/harnesses/antigravity/models.js";
import { createProviderProfile } from "../src/provider-profiles/store.js";
import { getSettings, updateSettings } from "../src/settings.js";

await getClusterNode();

// Signed in only when HOME holds a `signed-in` file: the machine has none, a profile home can.
const fixture = `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path'),readline=require('node:readline');
readline.createInterface({input:process.stdin}).on('line',line=>{
  const r=JSON.parse(line);
  if(r.method==='initialize')return process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{protocolVersion:1}})+'\\n');
  if(!fs.existsSync(path.join(process.env.HOME,'signed-in')))return process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{code:-32000,message:'Authentication required'}})+'\\n');
  const model={id:'model',name:'Model',type:'select',currentValue:'gemini-account',options:[{value:'gemini-account',name:'Account model'}]};
  const level={id:'thought_level',name:'Thinking Level',type:'select',currentValue:'high',options:['low','medium','high','xhigh'].map(value=>({value,name:value}))};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{sessionId:'s',configOptions:[model,level]}})+'\\n');
}).on('close',()=>process.exit(0));
`;

test("A node that signs in to Antigravity only through a profile still lists the account's models, and a failure is not cached", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "agy-profile-models-"));
  const previous = getSettings().runtimes.antigravity;
  const executable = path.join(root, "agy");
  await writeFile(executable, fixture);
  await chmod(executable, 0o755);
  updateSettings({ runtimes: { ...getSettings().runtimes, antigravity: { executable, configPath: path.join(root, ".gemini"), sessionPath: path.join(root, "sessions") } } });
  const account = { accountId: "agy-models-owner", username: "agy-models-owner", role: null, isRemoteLogin: false, homeNodeId: null };
  const originalWarn = console.warn;
  const warnings: unknown[][] = [];
  console.warn = (...args) => { warnings.push(args); };
  try {
    const profile = createProviderProfile(account.accountId, { provider: "antigravity", label: "Google" });
    await runAsAccount(account, async () => {
      const signedOut = await antigravityModels();
      assert.deepEqual(signedOut.map((model) => model.id), ["default"], "signed out: only the default");
      assert.match(JSON.stringify(warnings), /Authentication required/);
      warnings.length = 0;
      await mkdir(antigravityProfileHome(profile), { recursive: true });
      await writeFile(path.join(antigravityProfileHome(profile), "signed-in"), "x");
      const signedIn = await antigravityModels();
      assert.deepEqual(signedIn.map((model) => model.id), ["default", "gemini-account"], "the failed lookup was not pinned");
      assert.deepEqual(warnings, [], "successful profile discovery should not report a sign-in failure");
      assert.deepEqual(signedIn[1].thinkingLevels, ["low", "medium", "high"]);
    });
  } finally {
    console.warn = originalWarn;
    invalidateAntigravityModels();
    updateSettings({ runtimes: { ...getSettings().runtimes, antigravity: previous } });
    await rm(root, { recursive: true, force: true });
  }
});
