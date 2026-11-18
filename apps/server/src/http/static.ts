import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Small, dependency-free static file handler for the built game client
 * (apps/client/dist), so the game server can serve everything from one
 * address (http://<lan-ip>:2567/).
 *
 * - Paths are decoded, normalised and must stay inside the root (no traversal,
 *   no NUL bytes, no dot-files).
 * - Hashed Vite output under /assets/ is cached for a year (immutable); every
 *   other file revalidates (ETag / Last-Modified, 304s); index.html is no-cache.
 * - Text-like files (js, css, html, json, svg, wasm, txt) are gzipped once and
 *   kept in a small in-memory cache keyed by mtime, so a reload costs nothing.
 * - GET and HEAD only. A navigation request (Accept: text/html, no file
 *   extension) for an unknown path falls back to index.html; anything else 404s.
 */

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ktx2": "image/ktx2",
  ".hdr": "application/octet-stream",
};

const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".map", ".txt", ".svg", ".wasm", ".gltf"]);
/** Files larger than this are streamed uncompressed (keeps the gzip cache bounded). */
const GZIP_MAX_BYTES = 8 * 1024 * 1024;
const GZIP_CACHE_MAX_BYTES = 48 * 1024 * 1024;
const gzip = promisify(zlib.gzip);

export const mimeFor = (file: string) => MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";

export interface StaticHandler {
  /** Handles the request (returns true) or leaves it for the next handler (false). */
  (req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** True when the root holds a built client (index.html). */
  hasClient(): boolean;
  readonly root: string;
}

/** Page served at "/" when the client has not been built yet. */
const NOT_BUILT_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>HALOGEN server</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d10;color:#e8ecf1;font:16px/1.5 system-ui,sans-serif}
main{max-width:34rem;padding:2rem}code{background:#1b2027;padding:.15rem .4rem;border-radius:4px}h1{font-size:1.4rem;letter-spacing:.08em}</style></head>
<body><main><h1>HALOGEN game server is running</h1>
<p>The game client has not been built, so there is nothing to play at this address yet.</p>
<p>On the host machine, run <code>npm run host</code> (or <code>npm run build</code> and restart the server), then reload this page.</p>
<p>Server info: <a href="/__halogen/info" style="color:#7cc4ff">/__halogen/info</a></p></main></body></html>`;

interface GzEntry {
  mtime: number;
  body: Buffer;
}

export const createStaticHandler = (rootDir: string): StaticHandler => {
  const root = path.resolve(rootDir);
  const indexFile = path.join(root, "index.html");
  const gzCache = new Map<string, GzEntry>();
  let gzBytes = 0;
  let clientCheckedAt = 0;
  let clientPresent = false;

  const hasClient = () => {
    const now = Date.now();
    if (now - clientCheckedAt > 2000) {
      clientCheckedAt = now;
      clientPresent = fs.existsSync(indexFile);
    }
    return clientPresent;
  };

  /** Request path → absolute file path inside root, or null if it is unsafe. */
  const resolveSafe = (urlPath: string): string | null => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    if (decoded.includes("\0") || decoded.includes("\\")) return null;
    const segments = decoded.split("/").filter((s) => s.length > 0);
    // Reject traversal and hidden files outright instead of normalising them away.
    if (segments.some((s) => s === ".." || s.startsWith("."))) return null;
    const file = path.resolve(root, ...segments);
    if (file !== root && !file.startsWith(root + path.sep)) return null;
    return file;
  };

  /** Compressions in progress, so simultaneous first loads share one gzip pass. */
  const inflight = new Map<string, Promise<Buffer>>();
  const gzipped = (file: string, mtime: number): Promise<Buffer> => {
    const hit = gzCache.get(file);
    if (hit && hit.mtime === mtime) return Promise.resolve(hit.body);
    const key = `${file}|${mtime}`;
    let p = inflight.get(key);
    if (!p) {
      p = compress(file, mtime).finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    return p;
  };

  // zlib's async API runs on the libuv thread pool: the room simulation loop never waits on it.
  const compress = async (file: string, mtime: number): Promise<Buffer> => {
    const body = await gzip(await fsp.readFile(file), { level: 6 });
    const hit = gzCache.get(file);
    if (hit) gzBytes -= hit.body.length;
    gzCache.set(file, { mtime, body });
    gzBytes += body.length;
    // Evict oldest entries if the cache grew too large.
    for (const [k, v] of gzCache) {
      if (gzBytes <= GZIP_CACHE_MAX_BYTES) break;
      if (k === file) continue;
      gzCache.delete(k);
      gzBytes -= v.body.length;
    }
    return body;
  };

  const sendFile = async (req: IncomingMessage, res: ServerResponse, file: string, stat: fs.Stats, urlPath: string) => {
    const ext = path.extname(file).toLowerCase();
    const isIndex = file === indexFile;
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    res.setHeader("Content-Type", mimeFor(file));
    res.setHeader("ETag", etag);
    res.setHeader("Last-Modified", stat.mtime.toUTCString());
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (isIndex) res.setHeader("Cache-Control", "no-cache");
    else if (urlPath.startsWith("/assets/")) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    else res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");

    const canGzip = COMPRESSIBLE.has(ext) && stat.size > 1024 && stat.size <= GZIP_MAX_BYTES;
    if (canGzip) res.setHeader("Vary", "Accept-Encoding");

    const inm = req.headers["if-none-match"];
    if (inm && inm.split(",").some((t) => t.trim() === etag)) {
      res.statusCode = 304;
      res.end();
      return;
    }

    const acceptsGzip = /\bgzip\b/i.test(String(req.headers["accept-encoding"] ?? ""));
    if (canGzip && acceptsGzip) {
      const body = await gzipped(file, stat.mtimeMs);
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Content-Length", body.length);
      res.statusCode = 200;
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    res.setHeader("Content-Length", stat.size);
    res.statusCode = 200;
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    await new Promise<void>((resolve) => {
      const stream = fs.createReadStream(file);
      stream.on("error", () => {
        if (!res.headersSent) res.statusCode = 500;
        res.destroy();
        resolve();
      });
      res.on("close", () => {
        stream.destroy();
        resolve();
      });
      stream.pipe(res);
    });
  };

  const sendText = (req: IncomingMessage, res: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8") => {
    const buf = Buffer.from(body);
    res.statusCode = status;
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Length", buf.length);
    res.setHeader("Cache-Control", "no-cache");
    res.end(req.method === "HEAD" ? undefined : buf);
  };

  const statFile = async (file: string): Promise<fs.Stats | null> => {
    try {
      const st = await fsp.stat(file);
      return st.isFile() ? st : null;
    } catch {
      return null;
    }
  };

  const isNavigation = (req: IncomingMessage, urlPath: string) => {
    if (path.extname(urlPath) !== "") return false;
    const mode = req.headers["sec-fetch-mode"];
    if (mode === "navigate") return true;
    return /\btext\/html\b/i.test(String(req.headers.accept ?? ""));
  };

  const handler = (async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    const urlPath = (req.url ?? "/").split("?")[0].split("#")[0] || "/";

    if (!hasClient()) {
      if (urlPath === "/" || urlPath === "/index.html" || isNavigation(req, urlPath)) {
        sendText(req, res, 200, NOT_BUILT_HTML, "text/html; charset=utf-8");
      } else {
        sendText(req, res, 404, "Not found (client not built: run npm run build)");
      }
      return true;
    }

    const file = resolveSafe(urlPath);
    if (!file) {
      sendText(req, res, 400, "Bad request");
      return true;
    }
    let target = file;
    let st = await statFile(target);
    if (!st && (await fsp.stat(file).then((s) => s.isDirectory()).catch(() => false))) {
      target = path.join(file, "index.html");
      st = await statFile(target);
    }
    if (!st && isNavigation(req, urlPath)) {
      target = indexFile;
      st = await statFile(target);
    }
    if (!st) {
      sendText(req, res, 404, "Not found");
      return true;
    }
    await sendFile(req, res, target, st, target === indexFile ? "/index.html" : urlPath);
    return true;
  }) as StaticHandler;
  handler.hasClient = hasClient;
  Object.defineProperty(handler, "root", { value: root });
  return handler;
};
