import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { buildAppPage, sendAppPage } from "../src/server/app-page.js";
import { gzipStatic } from "../src/server/gzip-static.js";

const INDEX = `<!doctype html>
<html><head>
    <meta charset="utf-8" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="stylesheet" href="/styles.css" />
    <script src="/boot.js"></script>
</head><body>
    <a href="/elsewhere.js">not a file of the page</a>
    <script src="/vendor/codemirror/lib/codemirror.js"></script>
    <script src="/app.js" type="module"></script>
</body></html>`;

async function publicFolder(t: test.TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "app-page-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "app"));
  await writeFile(path.join(dir, "index.html"), INDEX);
  await writeFile(path.join(dir, "boot.js"), "window.booted = true;\n");
  await writeFile(path.join(dir, "styles.css"), "body { color: black; }\n");
  await writeFile(path.join(dir, "app.js"), 'import "./app/api.js";\n');
  await writeFile(path.join(dir, "app", "api.js"), "export const api = 1;\n");
  return dir;
}

/** A module graph two levels deep, with a module loaded only on demand. */
async function deeperModules(dir: string) {
  await writeFile(path.join(dir, "app.js"), 'import "./app/api.js";\nimport {\n  view,\n} from "./app/view.js";\nconst later = () => import("./app/lazy.js");\n');
  await writeFile(path.join(dir, "app", "view.js"), 'export * from "../app/deep.js";\nexport const view = "import nothing from \'./app/nowhere.js\'";\n');
  await writeFile(path.join(dir, "app", "deep.js"), "export const deep = 1;\n");
  await writeFile(path.join(dir, "app", "lazy.js"), "export const lazy = 1;\n");
}

const fingerprint = (text: string) => createHash("sha256").update(text).digest("base64url").slice(0, 12);

// 2026-12-13: a page through a 30–120 KB/s relay asked again for each of its ~250 files on every load.
test("the app page names its scripts and stylesheets by content, maps module imports to them, and allows only that map inline", async t => {
  const dir = await publicFolder(t);
  const { html, scriptHash } = await buildAppPage({ publicDir: dir });
  const api = `/app/api.js?v=${fingerprint("export const api = 1;\n")}`;
  const entry = `/app.js?v=${fingerprint('import "./app/api.js";\n')}`;
  const map = html.match(/<script type="importmap">(.*?)<\/script>/)?.[1];
  assert.ok(map, "the page has an import map");
  assert.deepEqual(JSON.parse(map).imports, { "/app.js": entry, "/app/api.js": api, "/boot.js": `/boot.js?v=${fingerprint("window.booted = true;\n")}` });
  assert.equal(scriptHash, createHash("sha256").update(map).digest("base64"), "the policy hash is the map's own");
  assert.ok(html.indexOf('type="importmap"') < html.indexOf("/boot.js?v="), "the map comes before the first script");
  assert.ok(html.includes(`<script src="${entry}" type="module">`), "the entry script is named by its fingerprint");
  assert.match(html, /<link rel="stylesheet" href="\/styles\.css\?v=[\w-]{12}" \/>/);
  assert.match(html, /href="\/elsewhere\.js">/, "a URL that is no file of the page is left alone");
  assert.match(html, /src="\/vendor\/codemirror\/lib\/codemirror\.js"/, "the editor's files are left alone when its folder is not given");

  const team = await buildAppPage({ publicDir: dir }, { manifestTeamId: "team-1" });
  assert.match(team.html, /href="\/team\/team-1\/manifest\.webmanifest" crossorigin="use-credentials"/);
  assert.doesNotMatch(team.html, /href="\/manifest\.webmanifest"/);
});

test("the page is sent gzipped with a 304 when unchanged; a file is kept for good only under its current fingerprint", async t => {
  const dir = await publicFolder(t);
  const app = express();
  app.use(rateLimit({ windowMs: 60_000, limit: 1_000 }));
  app.use((_request, response, next) => { response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'"); next(); });
  app.get("/", (request, response, next) => { sendAppPage({ publicDir: dir }, request, response).catch(next); });
  app.use(gzipStatic(dir));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const page = await fetch(`${base}/`, { headers: { "Accept-Encoding": "gzip" } });
  const html = await page.text();
  assert.equal(page.headers.get("content-encoding"), "gzip");
  assert.equal(page.headers.get("cache-control"), "no-cache");
  const map = html.match(/<script type="importmap">(.*?)<\/script>/)![1];
  assert.equal(page.headers.get("content-security-policy"), `default-src 'self'; script-src 'self' 'sha256-${createHash("sha256").update(map).digest("base64")}'`);
  const again = await fetch(`${base}/`, { headers: { "Accept-Encoding": "gzip", "If-None-Match": page.headers.get("etag")!, "Cache-Control": "max-age=0" } });
  assert.equal(again.status, 304);

  const api = JSON.parse(map).imports["/app/api.js"] as string;
  const current = await fetch(`${base}${api}`, { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(await current.text(), "export const api = 1;\n");
  assert.equal(current.headers.get("cache-control"), "public, max-age=31536000, immutable");
  const stale = await fetch(`${base}/app/api.js?v=not-this-one`, { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(stale.headers.get("cache-control"), "public, max-age=0", "an old page asking for an old fingerprint gets the current file, not kept");
  const plain = await fetch(`${base}/app/api.js`, { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(plain.headers.get("cache-control"), "public, max-age=0");

  await writeFile(path.join(dir, "app", "api.js"), "export const api = 22;\n");
  const changed = await (await fetch(`${base}/`, { headers: { "Accept-Encoding": "gzip" } })).text();
  const next = JSON.parse(changed.match(/<script type="importmap">(.*?)<\/script>/)![1]).imports["/app/api.js"];
  assert.notEqual(next, api, "a changed file gets a new fingerprint");
  assert.equal((await fetch(`${base}${api}`, { headers: { "Accept-Encoding": "gzip" } })).headers.get("cache-control"), "public, max-age=0");
});

// A repeat load through the same relay still took 3–7 s: the editor's files were checked again and sent unzipped, and
// the browser walked the modules one level of imports at a time.
test("every module the page imports statically is preloaded by its fingerprint, and the editor's linked files are fingerprinted", async t => {
  const dir = await publicFolder(t);
  await deeperModules(dir);
  const editor = await mkdtemp(path.join(os.tmpdir(), "app-page-editor-"));
  t.after(() => rm(editor, { recursive: true, force: true }));
  await mkdir(path.join(editor, "lib"));
  await writeFile(path.join(editor, "lib", "codemirror.js"), "window.CodeMirror = {};\n");
  const { html } = await buildAppPage({ publicDir: dir, codemirrorDir: editor });
  const preloaded = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)" \/>/g)].map(match => match[1].replace(/\?v=.*/, ""));
  assert.deepEqual(preloaded, ["/app/api.js", "/app/deep.js", "/app/view.js"], "static imports at any depth; not the entry, not import(), not text in a string");
  const imports = JSON.parse(html.match(/<script type="importmap">(.*?)<\/script>/)![1]).imports;
  for (const url of preloaded) assert.ok(html.includes(`<link rel="modulepreload" href="${imports[url]}" />`), `${url} is preloaded under the URL its importers ask for`);
  assert.ok(html.indexOf('type="importmap"') < html.indexOf('rel="modulepreload"'), "the map comes before the preloads, or the browser ignores it");
  assert.ok(html.includes(`src="/vendor/codemirror/lib/codemirror.js?v=${fingerprint("window.CodeMirror = {};\n")}"`));
  assert.equal(imports["/vendor/codemirror/lib/codemirror.js"], undefined, "the editor's classic scripts are not modules");

  const app = express();
  app.use(rateLimit({ windowMs: 60_000, limit: 1_000 }));
  app.use("/vendor/codemirror", gzipStatic(editor));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const editorFile = await fetch(`${base}/vendor/codemirror/lib/codemirror.js?v=${fingerprint("window.CodeMirror = {};\n")}`, { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(editorFile.headers.get("content-encoding"), "gzip");
  assert.equal(editorFile.headers.get("cache-control"), "public, max-age=31536000, immutable");
});

// 2026-12-24: a release lost a dialog of the page that one script takes as it loads. That script stopped, and the app stayed at its start screen.
test("every element a script takes from the page as it loads is in the page", async () => {
  const html = await readFile("public/index.html", "utf8"), missing: string[] = [];
  let taken = 0;
  for (const name of await readdir("public/app")) {
    if (!name.endsWith(".js")) continue;
    // Only what stands at the start of a line runs as the script loads. The views of the control center are made by control-views.js.
    for (const [, id] of (await readFile(path.join("public/app", name), "utf8")).matchAll(/^(?:(?:export )?const \w+ = )?document\.querySelector\("#(?!controlView-)([\w-]+)"\)/gm)) {
      taken++;
      if (!html.includes(`id="${id}"`)) missing.push(`${name} #${id}`);
    }
  }
  assert.ok(taken > 100, `only ${taken} elements found in the scripts`);
  assert.deepEqual(missing, []);
});
