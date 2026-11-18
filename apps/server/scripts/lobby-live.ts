/**
 * Live pre-match lobby check against a RUNNING game server (e.g. `npm run host`),
 * driven through the real client NetworkSession the way four friends' browsers use it:
 *
 *  - the host creates a lobby arena (Create Arena: `lobby: true`, tdm), 3 friends join;
 *  - everyone sees the same roster and hostId, in phase "waiting", on their own side;
 *  - firing while waiting: no shots, no damage, ammo untouched, no prediction corrections;
 *  - a team switch reaches every client; a non-host Start / settings change is ignored;
 *  - the host changes bot fill and time limit (all clients see it), then starts:
 *    live everywhere, bots balance the teams, 15 s of play with ~0 corrections / underruns;
 *  - the time limit ends the match → after the intermission the room is back in
 *    "waiting" with the same teams and no bots;
 *  - the host leaves → the next human by join order is host (state and listing);
 *  - Quick Play still starts at once.
 *
 * Usage: tsx scripts/lobby-live.ts [ws://<lan-ip>:2567]
 */
import { Client } from "@colyseus/sdk";
import { Btn, emptyInput, initPhysics, NET, Rng, TICK_DT, teamIndex, type GameEvent, type InputCommand, type RoomMeta, type WorldSnapshot } from "@halogen/shared";
import { NetworkSession } from "../../client/src/session/NetworkSession";
import type { NetStats as NetStatsLike } from "../../client/src/session/Session";
import { lanAddresses } from "../src/http/lan";

const ip = lanAddresses()[0]?.address ?? "127.0.0.1";
const endpoint = (process.argv[2] ?? `ws://${ip}:${process.env.PORT ?? 2567}`).replace(/\/+$/, "");

const fail: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${msg}`);
  if (!ok) fail.push(msg);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

await initPhysics();
console.log(`• live lobby check against ${endpoint}`);

// Lobby channel watcher (the arena listing friends see under Online).
const watcher = await new Client(endpoint).joinOrCreate("lobby", { name: "Watcher" });
const listing = new Map<string, { metadata?: RoomMeta }>();
watcher.onMessage("rooms", (l: { roomId: string; metadata?: RoomMeta }[]) => {
  listing.clear();
  for (const r of l) listing.set(r.roomId, r);
});
watcher.onMessage("+", ([id, data]: [string, { metadata?: RoomMeta }]) => listing.set(id, data));
watcher.onMessage("-", (id: string) => listing.delete(id));
watcher.onMessage("*", () => undefined);

interface Player {
  name: string;
  session: NetworkSession;
  rng: Rng;
  yaw: number;
  seq: number;
  gone: boolean;
  lastStats: NetStatsLike | null;
}
const loadouts = (["vanta", "lance", "ravager", "breaker"] as const).map((primary) => ({ primary, secondary: "sting" as const }));
const NAMES = ["Host", "Ayla", "Bram", "Cleo"];
const players: Player[] = [];
let roomId = "";
for (let i = 0; i < 4; i++) {
  const join = { name: NAMES[i], loadout: loadouts[i] };
  const c = new Client(endpoint);
  const room =
    i === 0
      ? await c.create("arena", { roomName: "Lobby live", mode: "tdm", maxHumans: 8, botFill: 0, botDifficulty: "normal", killLimit: 50, timeLimit: 0, lobby: true, ...join })
      : await c.joinById(roomId, join);
  roomId = room.roomId;
  const session = await NetworkSession.attach(room, loadouts[i]);
  players.push({ name: NAMES[i], session, rng: new Rng(900 + i), yaw: i * 1.6, seq: 0, gone: false, lastStats: null });
}
const [host, ayla, , cleo] = players;
const live = () => players.filter((p) => !p.gone);
const snap = (p: Player): WorldSnapshot => p.session.snapshot();
const me = (p: Player) => snap(p).players.find((x) => x.id === p.session.localId);
const colorIn = (p: Player, id: string) => snap(p).players.find((x) => x.id === id)?.color;
const meta = () => listing.get(roomId)?.metadata;

// ── Tick driver ───────────────────────────────────────────────────────
interface Window {
  shots: number;
  ownShots: number;
  damage: number;
  friendly: number;
  kills: number;
  corrections: number[];
  underruns: number[];
}
const newWindow = (): Window => ({ shots: 0, ownShots: 0, damage: 0, friendly: 0, kills: 0, corrections: [], underruns: [] });

/** Roam + optionally fire; two players aim at the nearest visible enemy when `aim` is on. */
const script = (p: Player, t: number, fire: boolean, aim: boolean): InputCommand => {
  if (aim && (p === host || p === ayla)) {
    const s = snap(p);
    const m = s.players.find((x) => x.id === p.session.localId);
    if (m?.alive) {
      const eye = { x: m.pos.x, y: m.pos.y + 1.62, z: m.pos.z };
      let best: { yaw: number; pitch: number; d: number } | null = null;
      for (const o of s.players) {
        if (o.id === m.id || o.color === m.color || !o.alive) continue;
        const chest = { x: o.pos.x, y: o.pos.y + 1.0, z: o.pos.z };
        const dx = chest.x - eye.x,
          dy = chest.y - eye.y,
          dz = chest.z - eye.z;
        const d = Math.hypot(dx, dy, dz);
        if (d > 70 || !p.session.physics.lineClear(eye, chest)) continue;
        if (!best || d < best.d) best = { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)), d };
      }
      if (best) {
        p.yaw = best.yaw;
        const c = emptyInput(++p.seq, best.yaw, best.pitch, 0);
        c.buttons |= Btn.Ads;
        if (t % 12 === 0) c.buttons |= Btn.Fire;
        return c;
      }
    }
  }
  if (t % 90 === 0) p.yaw += p.rng.range(-1.2, 1.2);
  const c = emptyInput(++p.seq, p.yaw + Math.sin(t / 50) * 0.3, Math.sin(t / 70) * 0.15, 0);
  c.moveZ = t % 240 < 200 ? 1 : 0;
  c.moveX = Math.sin(t / 37) > 0.6 ? 1 : Math.sin(t / 37) < -0.6 ? -1 : 0;
  if (t % 120 < 70 && !fire) c.buttons |= Btn.Sprint;
  if (p.rng.next() < 0.01) c.buttons |= Btn.Jump;
  if (fire && t % 30 < 20) c.buttons |= Btn.Fire; // semi-auto guns need edges: on/off pattern
  if (fire && t % 2 === 0) c.buttons &= ~Btn.Fire;
  return c;
};

let tick = 0;
let lateFrames = 0;
/** Tick every connected session at 60 Hz for up to `seconds`, or until `until()` holds. */
const run = async (seconds: number, opts: { fire?: boolean; aim?: boolean; until?: () => boolean } = {}) => {
  const w = newWindow();
  const start = performance.now();
  let next = start;
  while (performance.now() - start < seconds * 1000) {
    const now = performance.now();
    if (now < next) {
      await sleep(Math.max(0, Math.min(4, next - now)));
      continue;
    }
    if (now - next > 50) lateFrames++;
    next += TICK_DT * 1000;
    tick++;
    for (const p of live()) {
      for (const e of p.session.tick(script(p, tick, !!opts.fire, !!opts.aim)) as GameEvent[]) {
        if (e.type === "shot") {
          w.shots++;
          if (e.shooter === p.session.localId) w.ownShots++;
        } else if (e.type === "damage") {
          w.damage++;
          const a = colorIn(p, e.attacker);
          if (a !== undefined && teamIndex(a) >= 0 && a === colorIn(p, e.victim)) w.friendly++;
        } else if (e.type === "kill") w.kills++;
      }
      const s = p.session.netStats();
      if (s !== p.lastStats) {
        // a new one-second window
        p.lastStats = s;
        w.corrections.push(s.corrections);
        w.underruns.push(s.underruns);
      }
    }
    if (opts.until?.()) break;
  }
  return w;
};
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const avg = (a: number[]) => (a.length ? sum(a) / a.length : 0);

const homeOk = (p: Player) => {
  const m = me(p);
  if (!m || !m.alive) return false;
  const team = teamIndex(m.color);
  const redWest = p.session.map.redSide !== "east";
  return team >= 0 && ((team === 0) === redWest ? m.pos.x < -2 : m.pos.x > 2);
};
const rosterIds = (p: Player) => snap(p).players.map((x) => x.id).sort().join(",");
const teamsKey = (p: Player) =>
  snap(p)
    .players.filter((x) => !x.isBot)
    .map((x) => `${x.name}:${teamIndex(x.color)}`)
    .sort()
    .join(",");

// ── Waiting room ──────────────────────────────────────────────────────
console.log("\n• waiting room (4 humans)");
await run(2.5);
check(live().every((p) => snap(p).phase === "waiting"), `phase on every client: ${live().map((p) => snap(p).phase).join(", ")}`);
check(live().every((p) => snap(p).hostId === host.session.localId), "hostId = creator on every client");
check(live().every((p) => snap(p).lobby !== undefined), "lobby settings present on every client");
check(live().every((p) => rosterIds(p) === rosterIds(host)) && snap(host).players.length === 4, `identical rosters (${snap(host).players.map((x) => x.name).join(", ")})`);
check(live().every((p) => teamsKey(p) === teamsKey(host)), `identical teams: ${teamsKey(host)}`);
check(snap(host).players.every((x) => !x.isBot), "no bots while waiting");
check(live().every((p) => homeOk(p)), `everyone spawned on their own side (${live().map((p) => me(p)?.pos.x.toFixed(1)).join(", ")})`);
check(await (async () => (await run(1, { until: () => meta()?.phase === "waiting" && meta()?.hostName === "Host" }), meta()?.phase === "waiting" && meta()?.hostName === "Host"))(), `listing: phase ${meta()?.phase}, host ${meta()?.hostName}`);

const ammoBefore = live().map((p) => me(p)?.ammo.join("/"));
const clock0 = snap(host).timeLeft;
const wWait = await run(4, { fire: true });
check(wWait.shots === 0 && wWait.ownShots === 0, `fire attempts while waiting: ${wWait.shots} shot events (${wWait.ownShots} predicted)`);
check(wWait.damage === 0 && wWait.kills === 0, `no damage while waiting (${wWait.damage} damage, ${wWait.kills} kills)`);
check(live().every((p, i) => me(p)?.ammo.join("/") === ammoBefore[i]), `ammo untouched (${live().map((p) => me(p)?.ammo.join("/")).join(" ")})`);
check(sum(wWait.corrections) === 0, `prediction corrections while waiting: ${sum(wWait.corrections)} (${wWait.corrections.length} samples)`);
check(snap(host).timeLeft === clock0, `clock frozen (${clock0} → ${snap(host).timeLeft})`);
// Walking is not fenced to the home half (no damage is possible, so crossing is harmless).
console.log(`  · after walking: ${live().filter((p) => homeOk(p)).length}/4 still on their own half (not fenced)`);

// ── Teams ─────────────────────────────────────────────────────────────
console.log("\n• team switch");
const cleoTeam = teamIndex(me(cleo)!.color);
const to = (1 - cleoTeam) as 0 | 1;
cleo.session.setTeam(to);
await run(2, { until: () => live().every((p) => teamIndex(colorIn(p, cleo.session.localId) ?? -1) === to) });
check(live().every((p) => teamIndex(colorIn(p, cleo.session.localId) ?? -1) === to), `Cleo → team ${to}, seen by all 4 clients`);
await run(1);
check(homeOk(cleo), `Cleo respawned on her new side (x ${me(cleo)?.pos.x.toFixed(1)})`);
check(live().every((p) => teamsKey(p) === teamsKey(host)), `teams agree: ${teamsKey(host)}`);
await run(1, { until: () => meta()?.members?.find((m) => m.name === "Cleo")?.color === colorIn(host, cleo.session.localId) });
check(meta()?.members?.find((m) => m.name === "Cleo")?.color === colorIn(host, cleo.session.localId), "listing members carry Cleo's new colour");

// ── Host-only controls ───────────────────────────────────────────────
console.log("\n• host-only controls");
ayla.session.startMatch();
ayla.session.setLobbySettings({ botFill: 9, timeLimit: 3 });
await run(1);
check(live().every((p) => snap(p).phase === "waiting") && snap(host).lobby?.botFill === 0 && snap(host).lobby?.timeLimit === 0, `non-host Start / settings ignored (phase ${snap(host).phase}, botFill ${snap(host).lobby?.botFill})`);

host.session.setLobbySettings({ botFill: 4, timeLimit: 25 });
const settingsSeen = () => live().every((p) => snap(p).lobby?.botFill === 4 && snap(p).lobby?.timeLimit === 25);
await run(2, { until: settingsSeen });
check(settingsSeen(), `host settings on every client: ${live().map((p) => `${snap(p).lobby?.botFill}/${snap(p).lobby?.timeLimit}s`).join(" ")}`);
check(live().every((p) => Math.abs(snap(p).timeLeft - 25) < 0.05), `clock shows the new limit (${snap(host).timeLeft})`);
check(snap(host).players.every((x) => !x.isBot), "still no bots");
const lobbyTeams = teamsKey(host);

// ── Start ─────────────────────────────────────────────────────────────
console.log("\n• start");
host.session.startMatch();
const allLive = () => live().every((p) => snap(p).phase === "live");
await run(2, { until: allLive });
check(allLive(), `host Start → live on every client (${live().map((p) => snap(p).phase).join(", ")})`);
await run(1.5, { until: () => snap(host).players.filter((x) => x.isBot).length === 4 });
const bots = snap(host).players.filter((x) => x.isBot);
const counts = [0, 1].map((t) => snap(host).players.filter((x) => teamIndex(x.color) === t).length);
check(bots.length === 4, `4 bots added (${bots.length})`);
check(counts[0] === 4 && counts[1] === 4, `teams balanced: red ${counts[0]} / blue ${counts[1]}`);
check(teamsKey(host) === lobbyTeams, "humans kept their lobby teams");
check(live().every((p) => rosterIds(p) === rosterIds(host)), `rosters identical (${snap(host).players.length} players)`);

const wPlay = await run(15, { fire: true, aim: true });
check(wPlay.shots > 20 && wPlay.damage > 0, `combat: ${wPlay.shots} shot, ${wPlay.damage} damage, ${wPlay.kills} kill events`);
check(wPlay.friendly === 0, `no friendly fire (${wPlay.friendly})`);
check(avg(wPlay.corrections) < 1, `prediction corrections: avg ${avg(wPlay.corrections).toFixed(2)}/s per player, total ${sum(wPlay.corrections)} (n=${wPlay.corrections.length})`);
console.log(`  · non-zero correction samples (index of ${wPlay.corrections.length}): ${wPlay.corrections.map((c, i) => (c ? `${i}:${c}` : "")).filter(Boolean).join(" ") || "none"} (samples 0-3 cover the second of the Start respawn)`);
check(avg(wPlay.underruns) < 0.2, `interpolation underruns: avg ${avg(wPlay.underruns).toFixed(2)}/s per player, total ${sum(wPlay.underruns)}`);
check(live().every((p) => (p.session.netStats().ping ?? 0) < 30), `ping ${live().map((p) => p.session.netStats().ping).join("/")} ms`);

// ── Match end → back to the lobby ────────────────────────────────────
console.log("\n• match end → back to the lobby");
const ended = () => live().every((p) => snap(p).phase === "ended");
const wEnd = await run(15, { fire: true, aim: true, until: ended });
check(ended(), `25 s time limit → ${live().map((p) => snap(p).phase).join(", ")} (scores ${snap(host).teamScores.join(":")})`);
const t0 = performance.now();
const waitingAll = () => live().every((p) => snap(p).phase === "waiting");
const wInter = await run(NET.intermission + 4, { until: waitingAll });
check(waitingAll(), `after the intermission → waiting (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
await run(1);
check(snap(host).players.every((x) => !x.isBot) && snap(host).players.length === 4, `bots removed (${snap(host).players.length} players)`);
check(teamsKey(host) === lobbyTeams && live().every((p) => teamsKey(p) === lobbyTeams), `same teams kept: ${teamsKey(host)}`);
check(live().every((p) => homeOk(p)), "everyone back on their own side");
check(live().every((p) => snap(p).hostId === host.session.localId && snap(p).lobby?.botFill === 4), "host and lobby settings kept");
check(Math.abs(snap(host).timeLeft - 25) < 0.05, `clock reset and frozen (${snap(host).timeLeft})`);
const wBack = await run(2, { fire: true });
check(wBack.shots === 0 && wBack.damage === 0, `no firing back in the lobby (${wBack.shots} shots)`);
check(sum(wBack.corrections) === 0, `no corrections back in the lobby (${sum(wBack.corrections)})`);
console.log(`  · corrections around end/intermission: ${sum(wEnd.corrections) + sum(wInter.corrections)} (respawns while alive count once each)`);

// ── Host leaves ──────────────────────────────────────────────────────
console.log("\n• host leaves");
host.session.dispose();
host.gone = true;
const newHost = () => live().every((p) => snap(p).hostId === ayla.session.localId);
await run(2, { until: newHost });
check(newHost(), `next human by join order (Ayla) is host on all clients (${live().map((p) => p.name + "→" + snap(p).players.find((x) => x.id === snap(p).hostId)?.name).join(" ")})`);
await run(1.5, { until: () => meta()?.hostName === "Ayla" });
check(meta()?.hostName === "Ayla", `listing hostName ${meta()?.hostName}`);
cleo.session.startMatch();
await run(0.6);
check(live().every((p) => snap(p).phase === "waiting"), "a non-host still can't start");
ayla.session.startMatch();
await run(2, { until: allLive });
check(allLive(), "new host starts the rematch");
for (const p of live()) {
  p.session.dispose();
  p.gone = true;
}
const gone = async () => {
  const t = Date.now();
  while (listing.has(roomId) && Date.now() - t < 4000) await sleep(50);
  return !listing.has(roomId);
};
check(await gone(), "lobby arena gone from the listing after everyone left");

// ── Quick Play ───────────────────────────────────────────────────────
console.log("\n• quick play");
const qpRoom = await new Client(endpoint).joinOrCreate("arena", { name: "Solo", loadout: loadouts[0] });
const qp: Player = { name: "Solo", session: await NetworkSession.attach(qpRoom, loadouts[0]), rng: new Rng(7), yaw: 0, seq: 0, gone: false, lastStats: null };
players.push(qp);
await run(3, { until: () => snap(qp).players.some((x) => x.isBot) });
check(qpRoom.roomId !== roomId && snap(qp).phase === "live", `quick play: new room, phase ${snap(qp).phase}`);
check(snap(qp).lobby === undefined, "quick-play room has no lobby settings");
check(snap(qp).players.some((x) => x.isBot), `bots right away (${snap(qp).players.filter((x) => x.isBot).length})`);
const wQp = await run(3, { fire: true });
check(wQp.ownShots > 0, `quick play fires at once (${wQp.ownShots} predicted shots)`);
qp.session.dispose();
qp.gone = true;

await watcher.leave(true);
await sleep(300);
console.log(`  · test loop: ${tick} ticks, ${lateFrames} late by > 50 ms`);
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ live lobby check passed");
process.exit(fail.length ? 1 : 0);
