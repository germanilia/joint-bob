import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const teamSource = await readFile("public/app/control-team.js", "utf8");
const loadTeamsSource = teamSource.match(/^async function loadTeams\([\s\S]*?^}$/m)?.[0];
assert.ok(loadTeamsSource, "control-team.js defines loadTeams");

function teamList() {
  const asked: string[] = [];
  const page = { signedIn: false };
  const loadTeams: (force?: boolean) => Promise<void> = runInNewContext(`
    let teamsLoaded = false, teamsLoadPromise = null, knownClusters = [], knownUnreachable = [], hubTeams = new Map();
    ${loadTeamsSource}
    loadTeams`, {
    state: { isRemoteLogin: false }, Option: class {}, button: () => ({}), syncMobile: () => {}, startNewTeam: () => {},
    select: { value: "", options: [], replaceChildren: () => {} },
    newTeamButtons: { append: () => {}, replaceChildren: () => {} },
    api: async (path: string) => {
      asked.push(path);
      if (!page.signedIn) throw new Error(`Could not complete GET ${path}: Unauthorized`);
      return path === "/api/clusters" ? { clusters: [] } : { teams: [], unreachable: [] };
    },
  });
  return { asked, page, loadTeams };
}

test("a team list that failed while signed out is read again after sign-in", async () => {
  const { asked, page, loadTeams } = teamList();
  await assert.rejects(loadTeams(), /Unauthorized/);
  page.signedIn = true;
  await loadTeams();
  assert.equal(asked.length, 4);
});

test("readers of the team list share one request, and a loaded list is not read again", async () => {
  const { asked, page, loadTeams } = teamList();
  page.signedIn = true;
  await Promise.all([loadTeams(), loadTeams()]);
  await loadTeams();
  assert.equal(asked.length, 2);
});
