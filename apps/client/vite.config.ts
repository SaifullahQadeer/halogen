import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Dev-only asset tools for the converters (`/tools/operator.html`,
 * `/tools/trees.html`): lists and serves the raw Mixamo FBX files from
 * `assets-src/mixamo` and Poly Haven sources from `assets-src/polyhaven` (never
 * shipped), and writes converted GLB/JSON into `public/models` and baked
 * textures into `public/textures`.
 */
const assetTools = (): Plugin => ({
  name: "halogen-asset-tools",
  apply: "serve",
  configureServer(server) {
    const src = path.resolve(here, "../../assets-src/mixamo");
    const out = path.resolve(here, "public/models");
    server.middlewares.use("/__assets", (req, res, next) => {
      const url = decodeURIComponent((req.url ?? "").split("?")[0]);
      const send = (code: number, body: string, type = "application/json") => {
        res.statusCode = code;
        res.setHeader("Content-Type", type);
        res.end(body);
      };
      if (req.method === "GET" && (url === "/mixamo" || url === "/mixamo/")) {
        const files = fs.existsSync(src) ? fs.readdirSync(src).filter((f) => /\.fbx$/i.test(f)) : [];
        return send(200, JSON.stringify({ files: files.map((f) => ({ name: f, size: fs.statSync(path.join(src, f)).size })) }));
      }
      const get = /^\/mixamo\/([^/\\]+\.fbx)$/i.exec(url);
      if (req.method === "GET" && get) {
        const file = path.join(src, get[1]);
        if (!fs.existsSync(file)) return send(404, "{}");
        res.setHeader("Content-Type", "application/octet-stream");
        return fs.createReadStream(file).pipe(res);
      }
      const tex = /^\/mixamo\/textures\/([^/\\]+\.(png|jpe?g))$/i.exec(url);
      if (req.method === "GET" && tex) {
        const file = path.join(src, "textures", tex[1]);
        if (!fs.existsSync(file)) return send(404, "{}");
        res.setHeader("Content-Type", /png$/i.test(file) ? "image/png" : "image/jpeg");
        return fs.createReadStream(file).pipe(res);
      }
      if (req.method === "GET" && url === "/mixamo/textures") {
        const dir = path.join(src, "textures");
        return send(200, JSON.stringify({ files: fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(png|jpe?g)$/i.test(f)) : [] }));
      }
      // Poly Haven / Sketchfab sources (assets-src) for the tree baker and gun converter.
      const ph = /^\/((?:polyhaven|sketchfab)\/(?:[a-z0-9_.-]+\/)*[a-z0-9_.-]+\.(gltf|glb|bin|jpe?g|png))$/i.exec(url);
      if (req.method === "GET" && ph && !ph[1].includes("..")) {
        const file = path.join(here, "../../assets-src", ph[1]);
        if (!fs.existsSync(file)) return send(404, "{}");
        res.setHeader("Content-Type", /gltf$/i.test(file) ? "model/gltf+json" : /bin$/i.test(file) ? "application/octet-stream" : /png$/i.test(file) ? "image/png" : "image/jpeg");
        return fs.createReadStream(file).pipe(res);
      }
      const texOut = /^\/textures\/([a-z0-9_-]+\.(webp|png|jpg))$/i.exec(url);
      if (req.method === "POST" && texOut) {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          fs.writeFileSync(path.resolve(here, "public/textures", texOut[1]), Buffer.concat(chunks));
          send(200, JSON.stringify({ ok: true }));
        });
        return;
      }
      const thumb = /^\/maps\/([a-z0-9_-]+\.jpg)$/i.exec(url);
      if (req.method === "POST" && thumb) {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const dir = path.resolve(here, "public/maps");
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, thumb[1]), Buffer.concat(chunks));
          send(200, JSON.stringify({ ok: true }));
        });
        return;
      }
      const put = /^\/models\/([a-z0-9_-]+\.(glb|json))$/i.exec(url);
      if (req.method === "POST" && put) {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on("data", (c: Buffer) => {
          size += c.length;
          if (size > 64 * 1024 * 1024) req.destroy();
          else chunks.push(c);
        });
        req.on("end", () => {
          fs.mkdirSync(out, { recursive: true });
          fs.writeFileSync(path.join(out, put[1]), Buffer.concat(chunks));
          send(200, JSON.stringify({ ok: true, bytes: size }));
        });
        return;
      }
      next();
    });
  },
});

/**
 * Build id for the client's update check (VersionCheck.ts): baked into the
 * bundle and written to dist/version.json, so open tabs notice a newer build.
 */
const BUILD_ID = process.env.HALOGEN_BUILD_ID || Date.now().toString(36);
const versionFile = (): Plugin => ({
  name: "halogen-version",
  apply: "build",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build: BUILD_ID }) });
  },
});

/** Folders of files that never carry a hash in their name: cached by the service worker, keyed by their content. */
const CACHED_DIRS = ["models/", "textures/", "sounds/", "maps/", "fonts/"];

/**
 * Two files written after the build:
 *  - dist/asset-manifest.json: the total size of everything shipped, for the loading screen's real
 *    download percentage (core/DownloadTracker.ts).
 *  - dist/sw.js: a service worker that keeps the game's files (models, textures, sounds, maps, fonts and the
 *    hashed scripts) in the browser after the first visit, so later visits load without downloading them.
 *    Its cache is named after a hash of those files: it only refills when a file actually changed.
 * The worker is registered from index.html in the build only (never on the dev server).
 */
const offlineCache = (): Plugin => ({
  name: "halogen-offline-cache",
  apply: "build",
  transformIndexHtml() {
    const register = `if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("./sw.js").catch(function () {});`;
    return [{ tag: "script", children: register, injectTo: "head-prepend" }];
  },
  closeBundle() {
    const dist = path.resolve(here, "dist");
    if (!fs.existsSync(dist)) return;
    let bytes = 0;
    const hash = createHash("sha1");
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(full);
          continue;
        }
        if (/\.map$|^(asset-manifest|version)\.json$|^sw\.js$/.test(e.name)) continue;
        const size = fs.statSync(full).size;
        bytes += size;
        const rel = path.relative(dist, full).split(path.sep).join("/");
        if (CACHED_DIRS.some((d) => rel.startsWith(d))) hash.update(`${rel}:${size};`);
      }
    };
    walk(dist);
    fs.writeFileSync(path.join(dist, "asset-manifest.json"), JSON.stringify({ bytes }));
    const rev = hash.digest("hex").slice(0, 12);
    const worker = `// Generated by vite.config.ts. Cache-first for the game's files; everything else goes to the network.
const CACHE = "halogen-${rev}";
const DIRS = ${JSON.stringify([...CACHED_DIRS, "assets/"])};
const base = new URL(self.registration.scope).pathname;
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("halogen-") && k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.method !== "GET" || r.headers.has("range")) return;
  const u = new URL(r.url);
  if (u.origin !== location.origin || !DIRS.some((d) => u.pathname.startsWith(base + d))) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(r);
      if (hit) return hit;
      const res = await fetch(r);
      if (res.status === 200) cache.put(r, res.clone());
      return res;
    }),
  );
});
`;
    fs.writeFileSync(path.join(dist, "sw.js"), worker);
  },
});

export default defineConfig(({ command }) => ({
  define: { __BUILD_ID__: JSON.stringify(command === "build" ? BUILD_ID : "dev") },
  plugins: [assetTools(), versionFile(), offlineCache()],
  server: { port: 5173, strictPort: false },
  preview: { port: 4173 },
  build: {
    target: "es2022",
    sourcemap: true,
    // Rapier ships its WASM inlined (~2.4 MB) — expected for the physics chunk.
    chunkSizeWarningLimit: 4500,
    rolldownOptions: {
      output: {
        // Long-lived vendor chunks cache across game updates.
        codeSplitting: {
          groups: [
            { name: "rapier", test: /rapier3d/ },
            { name: "three", test: /node_modules[\/]three/ },
          ],
        },
      },
    },
  },
}));
