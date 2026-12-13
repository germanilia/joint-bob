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

export interface AppPage { html: string; scriptHash: string }

/** The page's HTML with fingerprinted asset URLs, its import map, and a team's manifest in place of the app's when one is named. */
export async function buildAppPage(publicDir: string, options: { manifestTeamId?: string } = {}): Promise<AppPage> {
  const [source, versions] = await Promise.all([readFile(path.join(publicDir, "index.html"), "utf8"), assetVersions(publicDir)]);
  let html = source;
  if (options.manifestTeamId) {
    if (!html.includes(APP_MANIFEST_LINK)) throw new Error("index.html no longer links the app manifest");
    // Credentials let the manifest carry the team's name.
    html = html.replace(APP_MANIFEST_LINK, `<link rel="manifest" href="/team/${encodeURIComponent(options.manifestTeamId)}/manifest.webmanifest" crossorigin="use-credentials" />`);
  }
  html = html.replace(/(\s(?:src|href)=")(\/[^"?#]+\.(?:m?js|css))"/g, (whole, before: string, url: string) => {
    const version = versions.get(url);
    return version ? `${before}${url}?v=${version}"` : whole;
  });
  const imports: Record<string, string> = {};
  for (const [url, version] of versions) if (!url.endsWith(".css")) imports[url] = `${url}?v=${version}`;
  const map = JSON.stringify({ imports });
  const scriptHash = createHash("sha256").update(map).digest("base64");
  // Before the first script: a map that arrives after a module has started loading is ignored.
  const first = html.indexOf("<script");
  if (first < 0) throw new Error("index.html has no script");
  html = `${html.slice(0, first)}<script type="importmap">${map}</script>\n    ${html.slice(first)}`;
  return { html, scriptHash };
}

interface SentPage { signature: string; scriptHash: string; etag: string; plain: Buffer; gzipped: Buffer }
const sentPages = new Map<string, SentPage>();
const SENT_PAGES = 20;

async function sentPage(publicDir: string, manifestTeamId?: string): Promise<SentPage> {
  const [index, versions] = await Promise.all([stat(path.join(publicDir, "index.html")), assetVersions(publicDir)]);
  const signature = `${index.size}-${Math.floor(index.mtimeMs)} ${[...versions.values()].join(",")}`;
  const key = `${publicDir}\0${manifestTeamId ?? ""}`;
  const kept = sentPages.get(key);
  if (kept?.signature === signature) {
    sentPages.delete(key);
    sentPages.set(key, kept);
    return kept;
  }
  const { html, scriptHash } = await buildAppPage(publicDir, { manifestTeamId });
  const plain = Buffer.from(html);
  const page = { signature, scriptHash, etag: `app-${createHash("sha256").update(plain).digest("base64url").slice(0, 20)}`, plain, gzipped: await gzipAsync(plain) };
  sentPages.delete(key);
  sentPages.set(key, page);
  if (sentPages.size > SENT_PAGES) sentPages.delete(sentPages.keys().next().value!);
  return page;
}

/** Sends the app page. It is checked again on every load (no-cache), and answered with 304 when nothing changed. */
export async function sendAppPage(publicDir: string, request: Request, response: Response, options: { manifestTeamId?: string } = {}): Promise<void> {
  const page = await sentPage(publicDir, options.manifestTeamId);
  const policy = response.getHeader("Content-Security-Policy");
  if (typeof policy === "string") response.setHeader("Content-Security-Policy", policy.replace("script-src 'self'", `script-src 'self' 'sha256-${page.scriptHash}'`));
  const gzipped = request.acceptsEncodings("gzip") === "gzip";
  response.set({ ETag: `"${page.etag}${gzipped ? "-gz" : ""}"`, "Cache-Control": "no-cache", Vary: "Accept-Encoding", ...(gzipped ? { "Content-Encoding": "gzip" } : {}) });
  response.type("html").send(gzipped ? page.gzipped : page.plain);
}
