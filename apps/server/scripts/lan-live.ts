/**
 * Live LAN check against a RUNNING game server (e.g. one started with
 * `npm run host`), driven the way friends' browsers use it:
 *
 *  - GET / and /__halogen/info over the LAN address;
 *  - 6 players sit in the lobby with names: everyone sees everyone, rename, leave;
 *  - 4 of them go into one team-deathmatch arena (leaving the lobby, like the
 *    client does); the 2 still in the menus see the arena's members by name;
 *  - the 4 play for S seconds through the real client NetworkSession
 *    (prediction, reconciliation, interpolation) and we check corrections,
 *    interpolation underruns, ping, bandwidth, roster agreement and that no
 *    remote player visibly teleports between rendered ticks.
 *
 * Usage: tsx scripts/lan-live.ts [ws://<lan-ip>:2567] [seconds=20]
 * (default URL: this machine's first LAN address on port $PORT or 2567).
 */
import { Client, type Room } from "@colyseus/sdk";
import { Btn, emptyInput, initPhysics, Rng, TEAM_COLORS, TICK_DT, type GameEvent, type InputCommand, type PresenceEntry, type RoomMeta, type ServerInfo } from "@halogen/shared";
import { NetworkSession } from "../../client/src/session/NetworkSession";
import { lanAddresses } from "../src/http/lan";

const ip = lanAddresses()[0]?.address ?? "127.0.0.1";
const endpoint = (process.argv[2] ?? `ws://${ip}:${process.env.PORT ?? 2567}`).replace(/\/+$/, "");
const SECONDS = Number(process.argv[3] ?? 20);
const httpBase = endpoint.replace(/^ws/i, "http");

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

await initPhysics(); // the client prediction worlds need Rapier
console.log(`• live LAN check against ${endpoint} · ${SECONDS}s of play`);

// ── HTTP: what a friend's browser loads first ─────────────────────────
{
  const page = await fetch(`${httpBase}/`, { headers: { Accept: "text/html" } }).catch(() => null);
  const html = page ? await page.text() : "";
  check(!!page && page.status === 200 && /<html/i.test(html), `GET ${httpBase}/ → ${page?.status ?? "unreachable"} (${html.length} B)`);
  const r = await fetch(`${httpBase}/__halogen/info`).catch(() => null);
  const info = r && r.ok ? ((await r.json()) as ServerInfo) : null;
  check(!!info && info.clientServed, `/__halogen/info: ${info ? `${info.name} v${info.version}, clientServed ${info.clientServed}, urls ${info.urls.join(" ")}` : "missing"}`);
}

// ── Lobby: 6 players in the menus ─────────────────────────────────────
interface LobbyUser {
  name: string;
  room: Room;
  presence: PresenceEntry[];
  rooms: Map<string, { clients?: number; metadata?: RoomMeta }>;
}
const joinLobby = async (name: string): Promise<LobbyUser> => {
  const room = await new Client(endpoint).joinOrCreate("lobby", { name });
  const u: LobbyUser = { name, room, presence: [], rooms: new Map() };
  room.onMessage("presence", (list: PresenceEntry[]) => (u.presence = list));
  room.onMessage("rooms", (list: { roomId: string; metadata?: RoomMeta }[]) => (u.rooms = new Map(list.map((x) => [x.roomId, x]))));
  room.onMessage("+", ([id, data]: [string, { metadata?: RoomMeta }]) => u.rooms.set(id, data));
  room.onMessage("-", (id: string) => u.rooms.delete(id));
  return u;
};
const NAMES = ["Ayla", "Bram", "Cleo", "Dev", "Eko", "Fynn"];
const OURS = new Set([...NAMES, "Cleo2"]);
/** Our test players in the list (a live server may also have real people in its menus). */
const names = (u: LobbyUser) => u.presence.filter((p) => OURS.has(p.name)).map((p) => p.name).sort().join(",");
const fullList = (u: LobbyUser) => u.presence.map((p) => p.id).sort().join(",");
const others = (u: LobbyUser) => u.presence.filter((p) => !OURS.has(p.name)).length;

console.log("\n• lobby (6 players)");
const lobby: LobbyUser[] = [];
for (const n of NAMES) lobby.push(await joinLobby(n));
const expected = [...NAMES].sort().join(",");
check(new Set(lobby.map((u) => u.room.roomId)).size === 1, `all 6 share one lobby room (${lobby[0].room.roomId})`);
check(await waitFor(() => lobby.every((u) => names(u) === expected)), `every player sees all 6 names: [${names(lobby[5])}]`);
check(lobby.every((u) => u.presence.find((p) => p.id === u.room.sessionId)?.name === u.name), "each player finds itself in the list");
check(lobby.every((u) => fullList(u) === fullList(lobby[0])), `everyone has the identical full list (${others(lobby[0])} other people on this server)`);
lobby[2].room.send("name", { name: "Cleo2" });
check(await waitFor(() => lobby.every((u) => u.presence.some((p) => p.name === "Cleo2") && !u.presence.some((p) => p.name === "Cleo"))), "rename Cleo → Cleo2 reaches everyone");
const leaver = lobby.pop()!;
await leaver.room.leave(true);
check(await waitFor(() => lobby.every((u) => names(u).split(",").length === 5 && !u.presence.some((p) => p.name === "Fynn"))), `Fynn left → everyone sees 5: [${names(lobby[0])}]`);

// ── Arena: 4 players in one TDM match ─────────────────────────────────
console.log("\n• arena (4 players, team deathmatch)");
interface Player {
  name: string;
  room: Room;
  session: NetworkSession;
  rng: Rng;
  yaw: number;
  seq: number;
  events: Map<string, number>;
  last: Map<string, { x: number; y: number; z: number; alive: boolean }>;
  jumps: number;
  spawnedAt: Map<string, number>;
  aims: boolean;
}
const players: Player[] = [];
const loadouts = (["lance", "vanta", "breaker", "ravager"] as const).map((primary) => ({ primary, secondary: "sting" as const }));
let arenaId = "";
for (let i = 0; i < 4; i++) {
  const u = lobby[i];
  const c = new Client(endpoint);
  const join = { name: u.name === "Cleo" ? "Cleo2" : u.name, loadout: loadouts[i] };
  const room =
    i === 0
      ? await c.create("arena", { roomName: "LAN party", mode: "tdm", maxHumans: 8, botFill: 0, botDifficulty: "normal", killLimit: 200, timeLimit: 0, ...join })
      : await c.joinById(arenaId, join);
  arenaId = room.roomId;
  const session = await NetworkSession.attach(room, loadouts[i]);
  void u.room.leave(true); // the client leaves the lobby once it is in a match
  players.push({ name: join.name, room, session, rng: new Rng(500 + i), yaw: i * 1.6, seq: 0, events: new Map(), last: new Map(), jumps: 0, spawnedAt: new Map(), aims: i < 2 });
}
const watchers = lobby.slice(4); // Eko stays in the menus
const meta = (u: LobbyUser) => u.rooms.get(arenaId)?.metadata;
const memberNames = (u: LobbyUser) => (meta(u)?.members ?? []).map((m) => m.name).sort().join(",");
const arenaNames = players.map((p) => p.name).sort().join(",");
check(await waitFor(() => watchers.every((u) => names(u) === "Eko")), `players in the match left the lobby; Eko sees [${watchers.map(names).join(";")}]`);
check(await waitFor(() => watchers.every((u) => memberNames(u) === arenaNames)), `lobby listing shows the arena's members: [${memberNames(watchers[0])}]`);
const mcolors = meta(watchers[0])?.members?.map((m) => m.color) ?? [];
const perTeam = TEAM_COLORS.map((col) => mcolors.filter((x) => x === col).length);
check(perTeam[0] === 2 && perTeam[1] === 2, `members carry team colours, 2 v 2 (${perTeam.join(" v ")})`);
check(meta(watchers[0])?.humans === 4 && meta(watchers[0])?.mode === "tdm", `listing: humans ${meta(watchers[0])?.humans}, mode ${meta(watchers[0])?.mode}, map ${meta(watchers[0])?.mapId}`);

/**
 * Players 1 and 2 (one per team) aim: scoped, at the chest of the nearest visible
 * enemy where they render it, a shot every 20 ticks. Otherwise they roam like the rest.
 */
const aimed = (p: Player, t: number): InputCommand | null => {
  const snap = p.session.snapshot();
  const me = snap.players.find((x) => x.id === p.session.localId);
  if (!me?.alive) return null;
  const eye = { x: me.pos.x, y: me.pos.y + 1.62 + (1.05 - 1.62) * me.crouch, z: me.pos.z };
  let best: { yaw: number; pitch: number; d: number } | null = null;
  for (const o of snap.players) {
    if (o.id === me.id || o.color === me.color || !o.alive || o.protectedFor > 0) continue;
    const chest = { x: o.pos.x, y: o.pos.y + 1.0 - 0.3 * o.crouch, z: o.pos.z };
    const dx = chest.x - eye.x,
      dy = chest.y - eye.y,
      dz = chest.z - eye.z;
    const d = Math.hypot(dx, dy, dz);
    if (d > 70 || !p.session.physics.lineClear(eye, chest)) continue;
    if (!best || d < best.d) best = { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)), d };
  }
  if (!best) return null;
  p.yaw = best.yaw;
  const c = emptyInput(++p.seq, best.yaw, best.pitch, 0);
  c.buttons |= Btn.Ads;
  if (me.ads > 0.95 && t % 20 === 0 && me.reload < 0 && me.ammo[0] > 0) c.buttons |= Btn.Fire;
  return c;
};

/** Human-ish input: run, strafe, turn, jump, sprint, burst fire. */
const script = (p: Player, t: number): InputCommand => {
  if (p.aims) {
    const c = aimed(p, t);
    if (c) return c;
  }
  if (t % 90 === 0) p.yaw += p.rng.range(-1.2, 1.2);
  const c = emptyInput(++p.seq, p.yaw + Math.sin(t / 50) * 0.3, Math.sin(t / 70) * 0.15, t % 600 > 520 ? 1 : 0);
  c.moveZ = t % 240 < 200 ? 1 : 0;
  c.moveX = Math.sin(t / 37) > 0.6 ? 1 : Math.sin(t / 37) < -0.6 ? -1 : 0;
  if (t % 120 < 70) c.buttons |= Btn.Sprint;
  if (p.rng.next() < 0.01) c.buttons |= Btn.Jump;
  if (t % 180 > 120) c.buttons |= Btn.Fire;
  return c;
};

const corrections: number[] = [];
const underruns: number[] = [];
const kbps: number[] = [];
const pings: number[] = [];
let frames = 0;
let lateFrames = 0;
let friendlyHits = 0;
const start = performance.now();
let tick = 0;
let next = start;
while (performance.now() - start < SECONDS * 1000) {
  const now = performance.now();
  if (now < next) {
    await sleep(Math.max(0, Math.min(4, next - now)));
    continue;
  }
  if (now - next > 50) lateFrames++; // this process fell behind (would skew the numbers)
  next += TICK_DT * 1000;
  tick++;
  for (const p of players) {
    for (const e of p.session.tick(script(p, tick)) as GameEvent[]) {
      p.events.set(e.type, (p.events.get(e.type) ?? 0) + 1);
      if (e.type === "spawn") p.spawnedAt.set(e.player, tick);
      if (e.type === "damage") {
        const roster = p.session.snapshot().players;
        const col = (id: string) => roster.find((x) => x.id === id)?.color;
        if (col(e.attacker) !== undefined && col(e.attacker) === col(e.victim)) friendlyHits++;
      }
    }
    // Smoothness of what this player renders for the others: no rendered jumps > 0.6 m per tick
    // (sprint ≈ 0.13 m/tick) except around a respawn.
    const snap = p.session.snapshot();
    for (const o of snap.players) {
      if (o.id === p.session.localId) continue;
      const prev = p.last.get(o.id);
      const recentSpawn = tick - (p.spawnedAt.get(o.id) ?? -999) < 30;
      if (prev && prev.alive && o.alive && !recentSpawn && tick > 120 && Math.hypot(o.pos.x - prev.x, o.pos.y - prev.y, o.pos.z - prev.z) > 0.6) p.jumps++;
      p.last.set(o.id, { x: o.pos.x, y: o.pos.y, z: o.pos.z, alive: o.alive });
    }
  }
  frames++;
  if (tick % 60 === 0 && tick > 180) {
    for (const p of players) {
      const s = p.session.netStats();
      corrections.push(s.corrections);
      underruns.push(s.underruns);
      kbps.push(s.kbps);
      if (s.ping > 0) pings.push(s.ping);
    }
  }
}

const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const pct = (a: number[], q: number) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((q / 100) * a.length))] : 0);
const total = (type: string) => players.reduce((a, p) => a + (p.events.get(type) ?? 0), 0);

console.log("\n• results");
const snaps = players.map((p) => p.session.snapshot());
const rosterKey = (s: (typeof snaps)[number]) => s.players.map((x) => `${x.name}`).filter((n) => OURS.has(n)).sort().join(",");
const rosterIds = (s: (typeof snaps)[number]) => s.players.map((x) => x.id).sort().join(",");
check(snaps.every((s) => rosterKey(s) === arenaNames), `every player sees every player: [${snaps.map(rosterKey).join(" | ")}]`);
check(snaps.every((s) => rosterIds(s) === rosterIds(snaps[0])), `rosters identical on every client (${snaps[0].players.length} players)`);
check(snaps.every((s) => s.mode === "tdm"), "everyone is in team deathmatch");
const scores = snaps.map((s) => s.teamScores.join(":"));
check(new Set(scores).size <= 2, `team scores agree across clients: ${scores.join(" ")}`);
check(total("shot") >= 20 && total("damage") > 0, `combat replicated: ${total("shot")} shot, ${total("damage")} damage, ${total("kill")} kill events`);
check(friendlyHits === 0, `no friendly fire in team deathmatch (${friendlyHits} team hits)`);
check(avg(corrections) < 1, `prediction corrections: avg ${avg(corrections).toFixed(2)}/s per player (p95 ${pct(corrections, 95)}, n=${corrections.length})`);
check(avg(underruns) < 0.2, `interpolation underruns: avg ${avg(underruns).toFixed(2)}/s per player (p95 ${pct(underruns, 95)})`);
const jumps = players.reduce((a, p) => a + p.jumps, 0);
check(jumps <= 2, `rendered remote-player jumps > 0.6 m/tick: ${jumps}`);
check(pings.length > 0 && avg(pings) < 30, `server-measured ping: avg ${avg(pings).toFixed(1)} ms, p95 ${pct(pings, 95)} ms`);
check(pct(kbps, 95) < 40, `downstream per player: avg ${avg(kbps).toFixed(1)} KiB/s, p95 ${pct(kbps, 95).toFixed(1)} KiB/s`);
console.log(`  · test loop: ${frames} ticks, ${lateFrames} late by > 50 ms`);

// ── Leaving ───────────────────────────────────────────────────────────
for (const p of players) p.session.dispose();
check(await waitFor(() => watchers.every((u) => !u.rooms.has(arenaId) || (meta(u)?.members?.length ?? 0) === 0), 4000), "arena gone from the listing after everyone left");
for (const u of watchers) await u.room.leave(true);
await sleep(200);
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ live LAN check passed");
process.exit(fail.length ? 1 : 0);
