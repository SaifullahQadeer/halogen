/**
 * LAN hosting test: one port serves the client, /__halogen/info, matchmaking
 * and the rooms; the lobby tracks presence; arena listings carry members.
 *
 *  - GET /__halogen/info over this machine's LAN address (CORS, ServerInfo fields);
 *  - static client: index.html (no-cache), hashed asset (immutable, gzip,
 *    HEAD, ETag → 304), MIME types, SPA fallback for navigations only, 404s,
 *    path traversal refused, "not built" page when dist is missing;
 *  - presence: 3 lobby clients incl. name sanitising, rename and leave;
 *  - RoomMeta.members follows humans joining and leaving an arena.
 *
 * Usage: tsx scripts/lan-test.ts
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { Client, type Room } from "@colyseus/sdk";
import { TEAM_COLORS, type PresenceEntry, type RoomMeta, type ServerInfo } from "@halogen/shared";
import { createGameServer, DEFAULT_CLIENT_DIR } from "../src/app";
import { lanAddresses } from "../src/http/lan";
import { createStaticHandler } from "../src/http/static";

const fail: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${msg}`);
  if (!ok) fail.push(msg);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond() && Date.now() - t0 < ms) await sleep(20);
  return cond();
};

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}
/** Raw HTTP request (the path is sent exactly as given, no normalisation, no auto-decompression). */
const request = (host: string, port: number, rawPath: string, headers: Record<string, string> = {}, method = "GET") =>
  new Promise<Res>((resolve, reject) => {
    const req = http.request({ host, port, path: rawPath, method, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });

// ── Fixture client build ─────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "halogen-lan-"));
const root = path.join(tmp, "dist");
const SECRET = "top-secret-outside-root";
fs.mkdirSync(path.join(root, "assets"), { recursive: true });
fs.mkdirSync(path.join(root, "models"), { recursive: true });
fs.mkdirSync(path.join(root, "sounds"), { recursive: true });
const INDEX = `<!doctype html><html><head><title>HALOGEN</title><script type="module" src="/assets/index-abc123.js"></script></head><body></body></html>`;
const JS = `export const hello = ${JSON.stringify("x".repeat(4000))};\n`;
fs.writeFileSync(path.join(root, "index.html"), INDEX);
fs.writeFileSync(path.join(root, "assets", "index-abc123.js"), JS);
fs.writeFileSync(path.join(root, "assets", "rapier-def456.wasm"), Buffer.alloc(2048, 7));
fs.writeFileSync(path.join(root, "models", "op.glb"), Buffer.from("glTF0000"));
fs.writeFileSync(path.join(root, "sounds", "shot.ogg"), Buffer.from("OggS0000"));
fs.writeFileSync(path.join(root, ".env"), SECRET);
fs.writeFileSync(path.join(tmp, "secret.txt"), SECRET);

const port = 4300 + Math.floor(Math.random() * 400);
const server = await createGameServer({ clientDir: root });
await server.listen(port);
const lan = lanAddresses();
const ip = lan[0]?.address ?? "127.0.0.1";
console.log(`• server :${port} · LAN address ${lan.length ? `${ip} (${lan[0].iface})` : "none (falling back to 127.0.0.1)"}`);

// ── /__halogen/info over the LAN address ─────────────────────────────
console.log("\n• server info");
{
  const r = await request(ip, port, "/__halogen/info", { Origin: "http://localhost:5173" });
  let info: ServerInfo | null = null;
  try {
    info = JSON.parse(r.body.toString("utf8")) as ServerInfo;
  } catch {
    /* checked below */
  }
  check(r.status === 200 && !!info, `GET http://${ip}:${port}/__halogen/info → ${r.status}`);
  check(r.headers["access-control-allow-origin"] === "*", `CORS: Access-Control-Allow-Origin ${r.headers["access-control-allow-origin"]}`);
  check(String(r.headers["content-type"]).startsWith("application/json"), `content-type ${r.headers["content-type"]}`);
  check(!!info && info.port === port && info.clientServed === true && typeof info.name === "string" && info.name.length > 0 && /^\d+\.\d+\.\d+/.test(info.version), `info fields: ${JSON.stringify(info)}`);
  if (lan.length) check(!!info && info.urls.includes(`http://${ip}:${port}/`), `info.urls lists http://${ip}:${port}/`);
  check(!!info && info.urls.every((u) => /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+\/$/.test(u) && !u.includes("127.0.0.1")), `info.urls are non-internal IPv4 only (${info?.urls.length ?? 0})`);
  const pre = await request(ip, port, "/__halogen/info", { Origin: "http://localhost:5173", "Access-Control-Request-Method": "GET" }, "OPTIONS");
  check(pre.status === 204, `CORS preflight → ${pre.status}`);
  const hc = await request(ip, port, "/__healthcheck");
  check(hc.status === 200, `Colyseus /__healthcheck still served → ${hc.status}`);
}

// ── Static client ────────────────────────────────────────────────────
console.log("\n• static client");
{
  const idx = await request(ip, port, "/", { Accept: "text/html" });
  check(idx.status === 200 && idx.body.toString() === INDEX, `GET / → ${idx.status}, index.html`);
  check(String(idx.headers["content-type"]).startsWith("text/html") && idx.headers["cache-control"] === "no-cache", `index: ${idx.headers["content-type"]}, cache-control ${idx.headers["cache-control"]}`);

  const cross = await request(ip, port, "/assets/index-abc123.js", { Origin: "http://evil.example" });
  check(
    !cross.headers["access-control-allow-origin"] && !cross.headers["access-control-allow-credentials"],
    `static files carry no CORS headers (got ${cross.headers["access-control-allow-origin"] ?? "none"})`,
  );

  const js = await request(ip, port, "/assets/index-abc123.js", { "Accept-Encoding": "gzip, deflate, br" });
  const unz = js.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(js.body).toString() : js.body.toString();
  check(js.status === 200 && unz === JS, `GET hashed asset → ${js.status}, ${js.body.length} B on the wire (${JS.length} B raw)`);
  check(js.headers["content-encoding"] === "gzip" && js.headers.vary === "Accept-Encoding", `gzip: ${js.headers["content-encoding"]}, vary ${js.headers.vary}`);
  check(String(js.headers["content-type"]).startsWith("text/javascript") && String(js.headers["cache-control"]).includes("immutable"), `asset: ${js.headers["content-type"]}, ${js.headers["cache-control"]}`);
  const plain = await request(ip, port, "/assets/index-abc123.js");
  check(plain.status === 200 && !plain.headers["content-encoding"] && plain.body.toString() === JS, "asset without Accept-Encoding is sent uncompressed");

  const head = await request(ip, port, "/assets/index-abc123.js", {}, "HEAD");
  check(head.status === 200 && head.body.length === 0 && Number(head.headers["content-length"]) === JS.length, `HEAD → ${head.status}, content-length ${head.headers["content-length"]}, empty body`);
  const etag = String(js.headers.etag ?? "");
  const nm = await request(ip, port, "/assets/index-abc123.js", { "If-None-Match": etag });
  check(!!etag && nm.status === 304 && nm.body.length === 0, `If-None-Match ${etag} → ${nm.status}`);

  const types: [string, string][] = [
    ["/assets/rapier-def456.wasm", "application/wasm"],
    ["/models/op.glb", "model/gltf-binary"],
    ["/sounds/shot.ogg", "audio/ogg"],
  ];
  for (const [p, t] of types) {
    const r = await request(ip, port, p);
    check(r.status === 200 && r.headers["content-type"] === t, `${p} → ${r.status} ${r.headers["content-type"]}`);
  }
  const glb = await request(ip, port, "/models/op.glb");
  check(String(glb.headers["cache-control"]).includes("must-revalidate"), `unhashed public file revalidates (${glb.headers["cache-control"]})`);

  const spa = await request(ip, port, "/play/some-room", { Accept: "text/html,application/xhtml+xml" });
  check(spa.status === 200 && spa.body.toString() === INDEX, `navigation to /play/some-room → ${spa.status} index.html`);
  const nav = await request(ip, port, "/play/some-room", { "Sec-Fetch-Mode": "navigate" });
  check(nav.status === 200 && nav.body.toString() === INDEX, `Sec-Fetch-Mode: navigate → ${nav.status} index.html`);
  const missingJs = await request(ip, port, "/assets/missing-000.js", { Accept: "text/html" });
  check(missingJs.status === 404, `missing asset → ${missingJs.status} (no SPA fallback for files)`);
  const missingApi = await request(ip, port, "/some/path", { Accept: "application/json" });
  check(missingApi.status === 404, `non-navigation unknown path → ${missingApi.status}`);

  for (const p of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2f..%2fsecret.txt", "/assets/%2e%2e/%2e%2e/secret.txt", "/..%5csecret.txt", "/.env", "/%00index.html"]) {
    const r = await request(ip, port, p, { Accept: "text/html" });
    check(r.status >= 400 && !r.body.toString().includes(SECRET), `traversal ${p} → ${r.status}`);
  }
  const post = await request(ip, port, "/index.html", {}, "POST");
  check(post.status === 404 || post.status === 405, `POST /index.html → ${post.status}`);
}

// "Not built" page: a static handler on an empty directory.
{
  const empty = path.join(tmp, "empty");
  fs.mkdirSync(empty);
  const h = createStaticHandler(empty);
  const s = http.createServer((req, res) => void h(req, res).then((ok) => ok || ((res.statusCode = 404), res.end())));
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as { port: number }).port;
  const r = await request("127.0.0.1", p, "/", { Accept: "text/html" });
  check(r.status === 200 && r.body.toString().includes("npm run build") && !h.hasClient(), `missing dist → "${r.status}" page telling the host to run npm run build`);
  const a = await request("127.0.0.1", p, "/assets/x.js");
  check(a.status === 404, `missing dist, asset → ${a.status}`);
  s.close();
}

// The real build, when present (informational on a fresh checkout).
if (fs.existsSync(path.join(DEFAULT_CLIENT_DIR, "index.html"))) {
  const h = createStaticHandler(DEFAULT_CLIENT_DIR);
  const s = http.createServer((req, res) => void h(req, res).then((ok) => ok || ((res.statusCode = 404), res.end())));
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as { port: number }).port;
  const html = fs.readFileSync(path.join(DEFAULT_CLIENT_DIR, "index.html"), "utf8");
  const refs = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  let ok = refs.length > 0;
  for (const ref of refs) {
    const r = await request("127.0.0.1", p, ref, { "Accept-Encoding": "gzip" });
    ok &&= r.status === 200 && r.headers["content-type"] !== "application/octet-stream";
  }
  check(ok, `apps/client/dist: index.html and its ${refs.length} /assets/ references served`);
  s.close();
} else console.log("  · apps/client/dist not built: skipped the real-build check");

// ── Presence ─────────────────────────────────────────────────────────
console.log("\n• lobby presence");
const endpoint = `ws://${ip}:${port}`;
interface LobbyUser {
  room: Room;
  presence: PresenceEntry[];
  rooms: Map<string, { metadata?: RoomMeta }>;
  gotRooms: boolean;
}
const joinLobby = async (name: unknown): Promise<LobbyUser> => {
  const u: LobbyUser = { room: null as unknown as Room, presence: [], rooms: new Map(), gotRooms: false };
  const room = await new Client(endpoint).joinOrCreate("lobby", { name });
  room.onMessage("presence", (list: PresenceEntry[]) => (u.presence = list));
  room.onMessage("rooms", (list: { roomId: string; metadata?: RoomMeta }[]) => {
    u.gotRooms = true;
    u.rooms = new Map(list.map((r) => [r.roomId, r]));
  });
  room.onMessage("+", ([id, data]: [string, { metadata?: RoomMeta }]) => u.rooms.set(id, data));
  room.onMessage("-", (id: string) => u.rooms.delete(id));
  u.room = room;
  return u;
};
const names = (u: LobbyUser) => u.presence.map((p) => p.name).sort().join(",");

const a = await joinLobby("Alice");
const b = await joinLobby("  B<o>b!!  ");
const c = await joinLobby("");
const all = [a, b, c];
const sameLobby = a.room.roomId === b.room.roomId && b.room.roomId === c.room.roomId;
check(sameLobby, `3 clients share one lobby room (${a.room.roomId})`);
check(await waitFor(() => all.every((u) => u.presence.length === 3)), `every client sees 3 online: [${names(a)}]`);
check(names(a) === "Alice,Bob,Operator", `names sanitised / defaulted: ${names(a)}`);
check(a.presence.every((p) => typeof p.id === "string" && p.since > 0 && p.since <= Date.now()), "entries carry id and since");
check(all.every((u) => u.presence.some((p) => p.id === u.room.sessionId)), "each client finds itself by session id");
check(all.every((u) => u.gotRooms), "realtime room listing still delivered (\"rooms\")");

c.room.send("name", { name: "Charlie the Very Long Name" });
check(await waitFor(() => all.every((u) => names(u) === "Alice,Bob,Charlie the Very")), `rename → everyone sees [${names(a)}] (max 16 chars)`);
c.room.send("name", { name: 42 });
check(await waitFor(() => names(a) === "Alice,Bob,Operator"), `invalid rename falls back to Operator: [${names(a)}]`);
await b.room.leave(true);
check(await waitFor(() => names(a) === "Alice,Operator" && names(c) === "Alice,Operator"), `leave → [${names(a)}]`);
// Abrupt disconnect (tab closed / Wi-Fi dropped): the entry must not linger.
const d = await joinLobby("Dropper");
check(await waitFor(() => names(a) === "Alice,Dropper,Operator"), `4th client joined → [${names(a)}]`);
await d.room.leave(false);
check(await waitFor(() => names(a) === "Alice,Operator"), `non-consented disconnect removes the entry → [${names(a)}]`);

// ── Arena members in the lobby listing ───────────────────────────────
console.log("\n• arena members");
const loadout = { primary: "vanta" as const, secondary: "sting" as const };
const host = await new Client(endpoint).create("arena", { roomName: "LAN party", mode: "tdm", maxHumans: 8, botFill: 2, botDifficulty: "easy", killLimit: 50, timeLimit: 0, name: "Host", loadout });
host.onMessage("*", () => undefined);
const meta = () => a.rooms.get(host.roomId)?.metadata;
const memberNames = () => (meta()?.members ?? []).map((m) => m.name).join(",");
check(await waitFor(() => memberNames() === "Host"), `listing shows members [${memberNames()}] after the host created the room`);
const guest = await new Client(endpoint).joinById(host.roomId, { name: "Guest", loadout });
guest.onMessage("*", () => undefined);
check(await waitFor(() => memberNames() === "Host,Guest"), `guest joined → members [${memberNames()}], humans ${meta()?.humans}`);
const colors = meta()?.members?.map((m) => m.color) ?? [];
check(colors.length === 2 && colors.every((col) => (TEAM_COLORS as readonly number[]).includes(col)) && colors[0] !== colors[1], `tdm members carry team colours (${colors.map((x) => "#" + x.toString(16)).join(", ")})`);
check(meta()?.humans === 2 && meta()?.bots === 2, `humans ${meta()?.humans}, bots ${meta()?.bots}`);
await guest.leave(true);
check(await waitFor(() => memberNames() === "Host"), `guest left → members [${memberNames()}]`);
check(c.rooms.get(host.roomId)?.metadata?.members?.length === 1, "second lobby client sees the same members");

// ── Cleanup ──────────────────────────────────────────────────────────
await host.leave(true);
await a.room.leave(true);
await c.room.leave(true);
await sleep(200);
await server.gracefullyShutdown(false);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ LAN hosting test passed");
process.exit(fail.length ? 1 : 0);
