/**
 * Live join-to-team-pick check against a RUNNING game server (e.g. `npm run host`),
 * driven through the real client NetworkSession the way friends' browsers use it:
 *
 *  - the host creates a lobby arena (tdm), a friend joins, the host starts → live;
 *  - a third player joins by room id with pickTeam (room card / arena code): pending on
 *    every client (not alive, no death timer), can't fire, takes no damage while others
 *    fire at where they are parked; sees both teams' members and the live team scores;
 *  - they deploy to Team A (blue) → spawn on blue's side, alive, protected, seen by all;
 *  - a fourth joins with pickTeam and sends an invalid team → the smaller team;
 *  - a fifth joins by Quick Play (joinOrCreate, no pickTeam) → spawns at once;
 *  - the time limit ends the match → results → back to "waiting" with everyone on a team;
 *  - prediction corrections stay ~0 throughout.
 *
 * Usage: tsx scripts/join-live.ts [ws://<lan-ip>:2567]
 */
import { Client, type Room } from "@colyseus/sdk";
import { Btn, emptyInput, initPhysics, Msg, NET, PENDING_COLOR, Rng, TEAM_COLORS, TICK_DT, teamIndex, type GameEvent, type InputCommand, type RoomMeta, type WorldSnapshot } from "@halogen/shared";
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
console.log(`• live join/team-pick check against ${endpoint}`);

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
  room: Room;
  session: NetworkSession;
  rng: Rng;
  yaw: number;
  seq: number;
  gone: boolean;
  lastStats: NetStatsLike | null;
  /** Aim at the nearest visible enemy and fire. */
  aims: boolean;
  /** Aim at this player's (parked) position and fire. */
  fireAt?: string;
}
const loadout = { primary: "vanta" as const, secondary: "sting" as const };
const players: Player[] = [];
const add = async (name: string, room: Room, aims = false) => {
  const session = await NetworkSession.attach(room, loadout);
  const p: Player = { name, room, session, rng: new Rng(500 + players.length), yaw: players.length * 1.3, seq: 0, gone: false, lastStats: null, aims };
  players.push(p);
  return p;
};
const live = () => players.filter((p) => !p.gone);
const snap = (p: Player): WorldSnapshot => p.session.snapshot();
const me = (p: Player) => snap(p).players.find((x) => x.id === p.session.localId);
const seen = (p: Player, id: string) => snap(p).players.find((x) => x.id === id);
const colorIn = (p: Player, id: string) => seen(p, id)?.color;

// ── Tick driver ───────────────────────────────────────────────────────
interface Window {
  shots: number;
  shotsBy: Map<string, number>;
  damage: number;
  damageTo: Map<string, number>;
  friendly: number;
  kills: number;
  corrections: number[];
  correctionsBy: Map<string, number>;
  underruns: number[];
}
const newWindow = (): Window => ({ shots: 0, shotsBy: new Map(), damage: 0, damageTo: new Map(), friendly: 0, kills: 0, corrections: [], correctionsBy: new Map(), underruns: [] });
const bump = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);

const aimCmd = (p: Player, from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }, t: number) => {
  const dx = to.x - from.x,
    dy = to.y - from.y,
    dz = to.z - from.z;
  const yaw = Math.atan2(-dx, -dz);
  p.yaw = yaw;
  const c = emptyInput(++p.seq, yaw, Math.atan2(dy, Math.hypot(dx, dz)), 0);
  c.buttons |= Btn.Ads;
  if (t % 12 === 0) c.buttons |= Btn.Fire;
  return c;
};

const script = (p: Player, t: number, fire: boolean): InputCommand => {
  const s = snap(p);
  const m = s.players.find((x) => x.id === p.session.localId);
  if (m?.alive && p.fireAt) {
    const target = s.players.find((x) => x.id === p.fireAt);
    if (target) return aimCmd(p, { x: m.pos.x, y: m.pos.y + 1.62, z: m.pos.z }, { x: target.pos.x, y: target.pos.y + 1.0, z: target.pos.z }, t);
  }
  if (m?.alive && p.aims && fire) {
    const eye = { x: m.pos.x, y: m.pos.y + 1.62, z: m.pos.z };
    let best: { x: number; y: number; z: number; d: number } | null = null;
    for (const o of s.players) {
      if (o.id === m.id || o.color === m.color || !o.alive || o.pending) continue;
      const chest = { x: o.pos.x, y: o.pos.y + 1.0, z: o.pos.z };
      const d = Math.hypot(chest.x - eye.x, chest.y - eye.y, chest.z - eye.z);
      if (d > 70 || !p.session.physics.lineClear(eye, chest)) continue;
      if (!best || d < best.d) best = { ...chest, d };
    }
    if (best) return aimCmd(p, eye, best, t);
  }
  if (t % 90 === 0) p.yaw += p.rng.range(-1.2, 1.2);
  const c = emptyInput(++p.seq, p.yaw + Math.sin(t / 50) * 0.3, Math.sin(t / 70) * 0.15, 0);
  c.moveZ = t % 240 < 200 ? 1 : 0;
  c.moveX = Math.sin(t / 37) > 0.6 ? 1 : Math.sin(t / 37) < -0.6 ? -1 : 0;
  if (t % 120 < 70 && !fire) c.buttons |= Btn.Sprint;
  if (p.rng.next() < 0.01) c.buttons |= Btn.Jump;
  if (fire && t % 30 < 20 && t % 2 === 1) c.buttons |= Btn.Fire;
  return c;
};

let tick = 0;
const run = async (seconds: number, opts: { fire?: boolean; until?: () => boolean } = {}) => {
  const w = newWindow();
  const start = performance.now();
  let next = start;
  while (performance.now() - start < seconds * 1000) {
    const now = performance.now();
    if (now < next) {
      await sleep(Math.max(0, Math.min(4, next - now)));
      continue;
    }
    next += TICK_DT * 1000;
    tick++;
    for (const p of live()) {
      for (const e of p.session.tick(script(p, tick, !!opts.fire)) as GameEvent[]) {
        if (e.type === "shot") {
          w.shots++;
          bump(w.shotsBy, `${p.name}<-${e.shooter}`);
        } else if (e.type === "damage") {
          w.damage++;
          bump(w.damageTo, e.victim);
          const a = colorIn(p, e.attacker);
          if (a !== undefined && teamIndex(a) >= 0 && a === colorIn(p, e.victim)) w.friendly++;
        } else if (e.type === "kill") w.kills++;
      }
      const s = p.session.netStats();
      if (s !== p.lastStats) {
        p.lastStats = s;
        w.corrections.push(s.corrections);
        bump(w.correctionsBy, p.name, s.corrections);
        w.underruns.push(s.underruns);
      }
    }
    if (opts.until?.()) break;
  }
  return w;
};
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const corrStr = (w: Window) => [...w.correctionsBy].map(([n, c]) => `${n} ${c}`).join(", ");
const allCorr: number[] = [];
const keep = (w: Window) => (allCorr.push(...w.corrections), w);

const homeOk = (p: Player) => {
  const m = me(p);
  if (!m || !m.alive) return false;
  const team = teamIndex(m.color);
  const redWest = p.session.map.redSide !== "east";
  return team >= 0 && ((team === 0) === redWest ? m.pos.x < -2 : m.pos.x > 2);
};
/** Active (non-pending) team counts as `p` sees them. */
const teamCounts = (p: Player) => {
  const n = [0, 0];
  for (const x of snap(p).players) {
    const t = teamIndex(x.color);
    if (!x.pending && t >= 0) n[t]++;
  }
  return n;
};
const meta = () => listing.get(roomId)?.metadata;

// ── Lobby → live ─────────────────────────────────────────────────────
console.log("\n• lobby room, host + friend, start");
const hostRoom = await new Client(endpoint).create("arena", { roomName: "Alpha", mode: "tdm", maxHumans: 8, botFill: 2, botDifficulty: "easy", killLimit: 200, timeLimit: 40, lobby: true, name: "U S A M A", loadout });
const roomId = hostRoom.roomId;
const host = await add("Host", hostRoom, true);
const friend = await add("Friend", await new Client(endpoint).joinById(roomId, { name: "Friend", loadout, pickTeam: true }), true);
await run(1.5);
check(snap(host).phase === "waiting" && snap(friend).phase === "waiting", `waiting room (${snap(host).phase}/${snap(friend).phase})`);
check(!me(friend)?.pending && !!me(friend)?.alive, "pickTeam ignored while the lobby waits (friend is a normal member)");
host.session.startMatch();
await run(3, { until: () => live().every((p) => snap(p).phase === "live") && snap(host).players.filter((x) => x.isBot).length === 2 });
check(live().every((p) => snap(p).phase === "live"), "host Start → live");
// Play until a team has scored (up to 12 s), so the joiner has live scores to see.
const wStart = keep(await run(12, { fire: true, until: () => snap(host).teamScores[0] + snap(host).teamScores[1] > 0 }));
console.log(`  · warm-up combat: ${wStart.shots} shots, ${wStart.damage} damage, scores ${snap(host).teamScores.join(":")}; corrections ${corrStr(wStart)}`);

// ── Third: pickTeam into the live match ──────────────────────────────
console.log("\n• third player joins by room id with pickTeam");
const t0 = performance.now();
const third = await add("Third", await new Client(endpoint).joinById(roomId, { name: "uMAR123", loadout, pickTeam: true }));
const T = third.session.localId;
console.log(`  · attach took ${(performance.now() - t0).toFixed(0)} ms`);
const firstMe = me(third);
check(firstMe?.pending === true && firstMe.alive === false && firstMe.respawnIn === 0, `first snapshot already pending (pending ${firstMe?.pending}, alive ${firstMe?.alive}, respawnIn ${firstMe?.respawnIn})`);
check(snap(third).phase === "live", `joiner sees phase ${snap(third).phase}`);
await run(1, { until: () => live().every((p) => !!seen(p, T)) });
check(
  live().every((p) => seen(p, T)?.pending === true && seen(p, T)?.alive === false),
  `pending on every client (${live().map((p) => `${p.name}:${seen(p, T)?.pending ? "pending" : "?"}/${seen(p, T)?.alive ? "alive" : "dead"}`).join(" ")})`,
);
check(colorIn(host, T) === PENDING_COLOR, "neutral colour on the others' screens");
const tc = teamCounts(third);
const names = (team: number) =>
  snap(third)
    .players.filter((x) => !x.pending && teamIndex(x.color) === team)
    .map((x) => x.name)
    .join(", ");
check(tc[0] === 2 && tc[1] === 2, `joiner sees both teams: Team A (blue) [${names(1)}] / Team B (red) [${names(0)}]`);
check(snap(third).players.some((x) => x.name === "U S A M A") && snap(third).players.some((x) => x.name === "Friend"), "joiner sees the host and the friend by name");
await run(1, { until: () => snap(third).teamScores.join() === snap(host).teamScores.join() });
check(snap(third).teamScores.join() === snap(host).teamScores.join(), `joiner sees the live team scores ${snap(third).teamScores.join(":")} (host ${snap(host).teamScores.join(":")})`);
await run(1.5, { until: () => meta()?.members?.some((m) => m.name === "uMAR123" && m.color === PENDING_COLOR) === true });
check(meta()?.members?.some((m) => m.name === "uMAR123" && m.color === PENDING_COLOR) === true, "listing shows the joiner in the neutral colour");

host.fireAt = T;
friend.fireAt = T;
const wPend = keep(await run(4, { fire: true }));
host.fireAt = undefined;
friend.fireAt = undefined;
const pendShots = [...wPend.shotsBy].filter(([k]) => k.endsWith(`<-${T}`)).reduce((a, [, n]) => a + n, 0);
const pendHostShots = [...wPend.shotsBy].filter(([k]) => k.endsWith(`<-${host.session.localId}`)).reduce((a, [, n]) => a + n, 0);
check(pendHostShots > 0, `others fired at the pending player's position (${pendHostShots} host shot events)`);
check((wPend.damageTo.get(T) ?? 0) === 0, `pending player took no damage (${wPend.damageTo.get(T) ?? 0})`);
check(pendShots === 0, `pending player can't fire (${pendShots} shot events, incl. predicted)`);
check(me(third)?.pending === true && me(third)?.alive === false && (me(third)?.pos.y ?? 0) < -50, `still pending, parked (y ${me(third)?.pos.y.toFixed(0)})`);
check((wPend.correctionsBy.get("Third") ?? 0) === 0, `no corrections while pending (${wPend.correctionsBy.get("Third") ?? 0})`);
console.log(`  · corrections while pending: ${corrStr(wPend)}`);

// ── Deploy to Team A (blue) ──────────────────────────────────────────
console.log("\n• deploy to Team A (blue)");
third.session.deploy(1);
const deployed = () => live().every((p) => seen(p, T)?.alive === true && seen(p, T)?.pending === false && seen(p, T)?.color === TEAM_COLORS[1]);
await run(2, { until: deployed });
check(deployed(), `alive, blue, not pending on every client (${live().map((p) => `${p.name}:${seen(p, T)?.alive}/${seen(p, T)?.color?.toString(16)}`).join(" ")})`);
check(homeOk(third), `spawned on blue's own side (x ${me(third)?.pos.x.toFixed(1)})`);
check((me(third)?.protectedFor ?? 0) > 0 && live().every((p) => p === third || (seen(p, T)?.protectedFor ?? 0) > 0), `spawn-protected (${me(third)?.protectedFor?.toFixed(2)} s)`);
check(live().every((p) => (seen(p, T)?.pos.y ?? -100) > -20), "visible in the map to everyone");
const wDep = keep(await run(4, { fire: true }));
check((wDep.correctionsBy.get("Third") ?? 0) <= 1, `prediction after deploy: ${wDep.correctionsBy.get("Third") ?? 0} corrections (all: ${corrStr(wDep)})`);
check((wDep.shotsBy.get(`Third<-${T}`) ?? 0) > 0, `deployed player fires (${wDep.shotsBy.get(`Third<-${T}`) ?? 0} predicted shots)`);
await run(1.5, { until: () => meta()?.members?.find((m) => m.name === "uMAR123")?.color === TEAM_COLORS[1] });
check(meta()?.members?.find((m) => m.name === "uMAR123")?.color === TEAM_COLORS[1], "listing shows the joiner on Team A");

// ── Fourth: pickTeam + invalid team ──────────────────────────────────
console.log("\n• fourth player joins with pickTeam and sends an invalid team");
const fourth = await add("Fourth", await new Client(endpoint).joinById(roomId, { name: "Fourth", loadout, pickTeam: true }));
const F = fourth.session.localId;
await run(1, { until: () => live().every((p) => !!seen(p, F)) });
check(me(fourth)?.pending === true && live().every((p) => seen(p, F)?.pending === true), "pending on every client");
const before = teamCounts(host);
const expect = before[0] <= before[1] ? 0 : 1;
fourth.room.send(Msg.Deploy, { team: 7 });
const fDeployed = () => live().every((p) => seen(p, F)?.alive === true && seen(p, F)?.pending === false);
await run(2, { until: fDeployed });
check(fDeployed(), "invalid team still deploys");
check(teamIndex(colorIn(host, F) ?? 0) === expect, `→ the smaller team (${expect === 1 ? "Team A / blue" : "Team B / red"}; teams were red ${before[0]} / blue ${before[1]})`);
check(homeOk(fourth), `on that team's side (x ${me(fourth)?.pos.x.toFixed(1)})`);

// ── Fifth: quick play ────────────────────────────────────────────────
console.log("\n• fifth player by Quick Play");
const qpRoom = await new Client(endpoint).joinOrCreate("arena", { name: "Quick", loadout });
check(qpRoom.roomId === roomId, `quick play landed in the same arena (${qpRoom.roomId === roomId ? "yes" : qpRoom.roomId})`);
const fifth = await add("Fifth", qpRoom);
const Q5 = fifth.session.localId;
check(me(fifth)?.pending === false, "first snapshot not pending");
await run(1.5, { until: () => me(fifth)?.alive === true && live().every((p) => seen(p, Q5)?.alive === true) });
check(me(fifth)?.alive === true && live().every((p) => seen(p, Q5)?.alive === true && !seen(p, Q5)?.pending), "spawns at once, seen alive by all");
check(teamIndex(colorIn(host, Q5) ?? 0) >= 0, "on a team");

// ── Play out → results → lobby ───────────────────────────────────────
console.log("\n• play out the match");
const wPlay = keep(await run(30, { fire: true, until: () => live().every((p) => snap(p).phase === "ended") }));
check(live().every((p) => snap(p).phase === "ended"), `time limit → ${live().map((p) => snap(p).phase).join(", ")} (scores ${snap(host).teamScores.join(":")})`);
check(wPlay.friendly === 0, `no friendly fire (${wPlay.friendly})`);
console.log(`  · combat: ${wPlay.shots} shots, ${wPlay.damage} damage, ${wPlay.kills} kills; corrections ${corrStr(wPlay)}`);
const waitingAll = () => live().every((p) => snap(p).phase === "waiting");
await run(NET.intermission + 4, { until: waitingAll });
check(waitingAll(), "after the intermission → waiting on every client");
await run(1);
const hs = snap(host).players;
check(hs.length === 5 && hs.every((x) => !x.isBot), `5 humans, no bots (${hs.map((x) => x.name).join(", ")})`);
check(live().every((p) => snap(p).players.every((x) => !x.pending && x.alive && teamIndex(x.color) >= 0)), "nobody pending, everyone alive on a team, on every client");
check(live().every((p) => homeOk(p)), "everyone on their own side");
const wBack = keep(await run(2, { fire: true }));
check(wBack.shots === 0 && sum(wBack.corrections) === 0, `lobby again: ${wBack.shots} shots, ${sum(wBack.corrections)} corrections`);

const avg = sum(allCorr) / Math.max(1, allCorr.length);
check(avg < 1, `prediction corrections overall: total ${sum(allCorr)}, avg ${avg.toFixed(2)}/s per player (n=${allCorr.length})`);

for (const p of live()) {
  p.session.dispose();
  p.gone = true;
}
await watcher.leave(true);
await sleep(300);
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ live join check passed");
process.exit(fail.length ? 1 : 0);
