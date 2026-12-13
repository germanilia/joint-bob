import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { Request, Response } from "express";

const gzipAsync = promisify(gzip);

/**
 * The app page (index.html) as it is sent: gzipped, with every script and stylesheet it uses named by a fingerprint of
 * its content (`/app/api.js?v=…`). An import map renames the module imports, which are relative, so every importer of a
 * file asks for the same fingerprinted URL. A fingerprinted file is sent as immutable (see `assetFingerprint`), so the
 * browser keeps it until its content changes, and a new release downloads only the files it changed.
 *
 * Measured on 2026-12-13 with headless Chrome from a Mac reaching the Contigos relay at 30–120 KB/s: the page took 54 s
 * to load the first time and 4–10 s after that, because the browser asked again for each of its ~250 files, one wave of
 * imports after another. A team's page (/teams/:id) was also sent unzipped: 372 KB against 75 KB.
 *
 * If the import map is refused (a browser without import maps, or a policy that drops it), the page still loads the
 * unfingerprinted files, as before.
 *
 * After that change a repeat load through the same relay still took 3–7 s: the editor's files (/vendor/codemirror, a
 * separate folder) were checked again and sent unzipped (696 KB, 176 KB zipped), and the browser walked the ~217
 * modules one level of imports at a time, even from its cache. Those files are now fingerprinted too (gzipStatic serves
 * them), and every module the page imports statically is named in a modulepreload link, so all of them start at once.
 */

const fingerprints = new Map<string, { key: string; hash: string }>();

/** A short fingerprint of a file's content, or undefined when it is not a file. Re-read only when its size or time changes. */
export async function assetFingerprint(file: string): Promise<string | undefined> {
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return undefined;
  const key = `${info.size}-${Math.floor(info.mtimeMs)}`;
  const known = fingerprints.get(file);
  if (known?.key === key) return known.hash;
  const hash = createHash("sha256").update(await readFile(file)).digest("base64url").slice(0, 12);
  fingerprints.set(file, { key, hash });
  return hash;
}

const FINGERPRINTED = /\.(?:m?js|css)$/;
const listings = new Map<string, Promise<string[]>>();

/** The page's scripts and stylesheets, as paths relative to the public folder. A release's folder does not change, so it is listed once. */
function assetFiles(publicDir: string): Promise<string[]> {
  let listing = listings.get(publicDir);
  if (!listing) {
    listing = readdir(publicDir, { recursive: true }).then(names => names.filter(name => FINGERPRINTED.test(name) && !name.split(path.sep).includes("node_modules")).sort());
    listing.catch(() => listings.delete(publicDir));
    listings.set(publicDir, listing);
  }
  return listing;
}

/** URL path → fingerprint, for every script and stylesheet in the public folder. */
export async function assetVersions(publicDir: string): Promise<Map<string, string>> {
  const files = await assetFiles(publicDir);
  const hashes = await Promise.all(files.map(name => assetFingerprint(path.join(publicDir, name))));
  const versions = new Map<string, string>();
  files.forEach((name, index) => { if (hashes[index]) versions.set(encodeURI(`/${name.split(path.sep).join("/")}`), hashes[index]!); });
  return versions;
}

const APP_MANIFEST_LINK = '<link rel="manifest" href="/manifest.webmanifest" />';
const ASSET_URL = /(\s(?:src|href)=")(\/[^"?#]+\.(?:m?js|css))"/g;
const CODEMIRROR = "/vendor/codemirror/";

/** Where the page's files are: the public folder, and the editor's own folder served at /vendor/codemirror. */
export interface AppRoots { publicDir: string; codemirrorDir?: string }

interface PageSource { key: string; text: string }
const sources = new Map<string, PageSource>();

async function pageSource(publicDir: string): Promise<{ key: string; text: string }> {
  const file = path.join(publicDir, "index.html");
  const info = await stat(file);
  const key = `${info.size}-${Math.floor(info.mtimeMs)}`;
  const kept = sources.get(file);
  if (kept?.key === key) return kept;
  const source = { key, text: await readFile(file, "utf8") };
  sources.set(file, source);
  return source;
}

/** The fingerprints of the public folder's files, and of the editor files the page links (only those: the package has hundreds). */
async function pageVersions(roots: AppRoots, source: string): Promise<{ modules: Map<string, string>; urls: Map<string, string> }> {
  const modules = await assetVersions(roots.publicDir);
  const urls = new Map(modules);
  const codemirrorDir = roots.codemirrorDir;
  if (codemirrorDir) {
    const linked = [...new Set([...source.matchAll(ASSET_URL)].map(match => match[2]).filter(url => url.startsWith(CODEMIRROR)))];
    const hashes = await Promise.all(linked.map(url => {
      const file = path.join(codemirrorDir, decodeURI(url.slice(CODEMIRROR.length)));
      return file.startsWith(codemirrorDir + path.sep) ? assetFingerprint(file) : undefined;
    }));
    linked.forEach((url, index) => { if (hashes[index]) urls.set(url, hashes[index]!); });
  }
  return { modules, urls };
}

const STATIC_IMPORT = /(?:^|[;}\n])\s*(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?(["'])(\.{0,2}\/[^"'\n]+)\1/g;
const importLists = new Map<string, { hash: string; imports: string[] }>();

/** The modules a module imports statically (not `import()`), as URL paths. */
async function staticImports(publicDir: string, url: string, hash: string): Promise<string[]> {
  const file = path.join(publicDir, decodeURI(url));
  const known = importLists.get(file);
  if (known?.hash === hash) return known.imports;
  const text = await readFile(file, "utf8").catch(() => "");
  const imports = [...new Set([...text.matchAll(STATIC_IMPORT)].map(match => new URL(match[2], `http://page${url}`).pathname))];
  importLists.set(file, { hash, imports });
  return imports;
}

/** Every module the page's module scripts import statically, at any depth, without the entries themselves. */
async function staticModuleGraph(publicDir: string, html: string, modules: Map<string, string>): Promise<string[]> {
  const entries = [...html.matchAll(/<script\b[^>]*\btype="module"[^>]*>/g)].map(tag => tag[0].match(/\bsrc="([^"?#]+)/)?.[1]).filter((url): url is string => Boolean(url && modules.has(url)));
  const seen = new Set(entries), found: string[] = [];
  for (let queue = [...entries]; queue.length;) {
    const next: string[] = [];
    await Promise.all(queue.map(async url => {
      for (const imported of await staticImports(publicDir, url, modules.get(url)!)) {
        if (seen.has(imported) || !modules.has(imported)) continue;
        seen.add(imported);
        found.push(imported);
        next.push(imported);
      }
    }));
    queue = next;
  }
  return found.sort();
}

export interface AppPage { html: string; scriptHash: string }

/** The page's HTML with fingerprinted asset URLs, its import map and module preloads, and a team's manifest in place of the app's when one is named. */
export async function buildAppPage(roots: AppRoots, options: { manifestTeamId?: string } = {}): Promise<AppPage> {
  const source = (await pageSource(roots.publicDir)).text;
  const { modules, urls } = await pageVersions(roots, source);
  let html = source;
  if (options.manifestTeamId) {
    if (!html.includes(APP_MANIFEST_LINK)) throw new Error("index.html no longer links the app manifest");
    // Credentials let the manifest carry the team's name.
    html = html.replace(APP_MANIFEST_LINK, `<link rel="manifest" href="/team/${encodeURIComponent(options.manifestTeamId)}/manifest.webmanifest" crossorigin="use-credentials" />`);
  }
  const preloads = await staticModuleGraph(roots.publicDir, html, modules);
  html = html.replace(ASSET_URL, (whole, before: string, url: string) => {
    const version = urls.get(url);
    return version ? `${before}${url}?v=${version}"` : whole;
  });
  const imports: Record<string, string> = {};
  for (const [url, version] of modules) if (!url.endsWith(".css")) imports[url] = `${url}?v=${version}`;
  const map = JSON.stringify({ imports });
  const scriptHash = createHash("sha256").update(map).digest("base64");
  // Before the first script: a map that arrives after a module has started loading is ignored, so the preloads come after it.
  const first = html.indexOf("<script");
  if (first < 0) throw new Error("index.html has no script");
  const links = preloads.map(url => `<link rel="modulepreload" href="${imports[url]}" />`).join("");
  html = `${html.slice(0, first)}<script type="importmap">${map}</script>\n    ${links}\n    ${html.slice(first)}`;
  return { html, scriptHash };
}

interface SentPage { signature: string; scriptHash: string; etag: string; plain: Buffer; gzipped: Buffer }
const sentPages = new Map<string, SentPage>();
const SENT_PAGES = 20;

async function sentPage(roots: AppRoots, manifestTeamId?: string): Promise<SentPage> {
  const source = await pageSource(roots.publicDir);
  const { urls } = await pageVersions(roots, source.text);
  const signature = `${source.key} ${[...urls.values()].join(",")}`;
  const key = `${roots.publicDir}\0${roots.codemirrorDir ?? ""}\0${manifestTeamId ?? ""}`;
  const kept = sentPages.get(key);
  if (kept?.signature === signature) {
    sentPages.delete(key);
    sentPages.set(key, kept);
    return kept;
  }
  const { html, scriptHash } = await buildAppPage(roots, { manifestTeamId });
  const plain = Buffer.from(html);
  const page = { signature, scriptHash, etag: `app-${createHash("sha256").update(plain).digest("base64url").slice(0, 20)}`, plain, gzipped: await gzipAsync(plain) };
  sentPages.delete(key);
  sentPages.set(key, page);
  if (sentPages.size > SENT_PAGES) sentPages.delete(sentPages.keys().next().value!);
  return page;
}

/** Sends the app page. It is checked again on every load (no-cache), and answered with 304 when nothing changed. */
export async function sendAppPage(roots: AppRoots, request: Request, response: Response, options: { manifestTeamId?: string } = {}): Promise<void> {
  const page = await sentPage(roots, options.manifestTeamId);
  const policy = response.getHeader("Content-Security-Policy");
  if (typeof policy === "string") response.setHeader("Content-Security-Policy", policy.replace("script-src 'self'", `script-src 'self' 'sha256-${page.scriptHash}'`));
  const gzipped = request.acceptsEncodings("gzip") === "gzip";
  response.set({ ETag: `"${page.etag}${gzipped ? "-gz" : ""}"`, "Cache-Control": "no-cache", Vary: "Accept-Encoding", ...(gzipped ? { "Content-Encoding": "gzip" } : {}) });
  response.type("html").send(gzipped ? page.gzipped : page.plain);
}
