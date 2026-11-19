/**
 * Multiplayer integration / load test.
 *
 * Boots the authoritative server in-process (optionally with simulated
 * latency), connects N clients through the *real* client NetworkSession
 * (prediction, reconciliation, interpolation — the exact browser code), plays
 * scripted input for S seconds, then verifies:
 *
 *  - every client sees every human, scores and kills replicate;
 *  - interpolation accuracy: a remote player's rendered position on client B
 *    matches the server's own lag-compensation history at B's view tick
 *    (i.e. what B shoots at is exactly where the server rewinds hitboxes);
 *  - prediction stays in agreement with the server (few corrections);
 *  - bandwidth per client and server tick cost stay within budget.
 *
 * Usage: tsx scripts/net-test.ts [clients=8] [latencyMs=0] [seconds=10]
 */
import { matchMaker } from "@colyseus/core";
import { Client, type Room } from "@colyseus/sdk";
import { Btn, emptyInput, Rng, TICK_DT, type GameEvent, type GameWorld, type HitboxPose, type InputCommand } from "@halogen/shared";
import { NetworkSession } from "../../client/src/session/NetworkSession";

const CLIENTS = Number(process.argv[2] ?? 8);
const LATENCY = Number(process.argv[3] ?? 0);
const SECONDS = Number(process.argv[4] ?? 10);
if (LATENCY > 0) process.env.HALOGEN_LATENCY = String(LATENCY);
const { createGameServer } = await import("../src/app");

const port = 3100 + Math.floor(Math.random() * 400);
const fail: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${msg}`);
  if (!ok) fail.push(msg);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const server = await createGameServer();
await server.listen(port);
console.log(`• server :${port} · ${CLIENTS} clients · ${LATENCY} ms simulated RTT · ${SECONDS}s`);

const endpoint = `ws://localhost:${port}`;
interface Bot {
  marksman: boolean;
  /** Tick of the marksman's last trigger pull. */
  lastFire: number;
  shots: number;
  confirmed: number;
  name: string;
  room: Room;
  session: NetworkSession;
  rng: Rng;
  yaw: number;
  seq: number;
  events: Map<string, number>;
}
const bots: Bot[] = [];
let roomId = "";
for (let i = 0; i < CLIENTS; i++) {
  const name = `Tester${i + 1}`;
  const marksman = i < 2;
  const loadout = { primary: marksman ? ("lance" as const) : (["vanta", "breaker", "lance"] as const)[i % 3], secondary: "sting" as const };
  const c = new Client(endpoint);
  const room = i === 0 ? await c.create("arena", { roomName: "Net test", mode: "ffa", maxHumans: 12, botFill: 2, botDifficulty: "normal", killLimit: 100, timeLimit: 0, name, loadout }) : await c.joinById(roomId, { name, loadout });
  roomId = room.roomId;
  const session = await NetworkSession.attach(room, loadout);
  bots.push({ marksman, lastFire: -999, shots: 0, confirmed: 0, name, room, session, rng: new Rng(1000 + i), yaw: i, seq: 0, events: new Map() });
}
const serverRoom = matchMaker.getLocalRoomById(roomId) as unknown as { world: GameWorld; stats: { avgTickMs: number; maxTickMs: number; p99TickMs: number } };
const world = serverRoom.world;
console.log(`• ${CLIENTS} clients joined arena ${roomId}`);

/**
 * Marksman: stand still scoped and fire at the chest of the nearest visible,
 * unprotected opponent exactly where this client *renders* it. Only the
 * server's damage event counts as a hit — this measures lag compensation.
 */
const marksmanScript = (b: Bot, t: number): InputCommand => {
  const snap = b.session.snapshot();
  const me = snap.players.find((p) => p.id === b.session.localId)!;
  const c = emptyInput(++b.seq, b.yaw, 0, 0);
  c.buttons |= Btn.Ads;
  if (!me.alive) return c;
  const eye = { x: me.pos.x, y: me.pos.y + 1.62 + (1.05 - 1.62) * me.crouch, z: me.pos.z };
  let best: { yaw: number; pitch: number; d: number } | null = null;
  for (const p of snap.players) {
    if (p.id === me.id || !p.alive || p.protectedFor > 0) continue;
    const chest = { x: p.pos.x, y: p.pos.y + 1.0 - 0.3 * p.crouch, z: p.pos.z };
    const dx = chest.x - eye.x,
      dy = chest.y - eye.y,
      dz = chest.z - eye.z;
    const d = Math.hypot(dx, dy, dz);
    if (d > 60 || !b.session.physics.lineClear(eye, chest)) continue;
    if (!best || d < best.d) best = { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)), d };
  }
  if (best) {
    b.yaw = best.yaw;
    c.yaw = best.yaw;
    c.pitch = best.pitch;
    // One shot per bolt cycle (70 ticks), fired as soon as a target is in view: a pull
    // during the cycle would be dropped by the sim yet counted here as a miss.
    if (me.ads > 0.95 && t - b.lastFire >= 70 && me.reload < 0 && me.ammo[0] > 0) {
      c.buttons |= Btn.Fire;
      b.shots++;
      b.lastFire = t;
    }
  }
  return c;
};

/** Scripted, human-ish input: run, strafe, turn, jump, sprint, burst fire. */
const script = (b: Bot, t: number): InputCommand => {
  if (b.marksman) return marksmanScript(b, t);
  if (t % 90 === 0) b.yaw += b.rng.range(-1.2, 1.2);
  const c = emptyInput(++b.seq, b.yaw + Math.sin(t / 50) * 0.3, Math.sin(t / 70) * 0.15, t % 600 > 520 ? 1 : 0);
  c.moveZ = t % 240 < 200 ? 1 : 0;
  c.moveX = Math.sin(t / 37 + b.seq * 0.001) > 0.6 ? 1 : Math.sin(t / 37) < -0.6 ? -1 : 0;
  if (t % 120 < 70) c.buttons |= Btn.Sprint;
  if (b.rng.next() < 0.01) c.buttons |= Btn.Jump;
  if (t % 180 > 120) c.buttons |= Btn.Fire;
  return c;
};

// Fixed 60 Hz loop with a drift-free accumulator (Windows timers are coarse).
const interpErr: number[] = [];
const corrections: number[] = [];
const underruns: number[] = [];
const kbps: number[] = [];
const pending: number[] = [];
const start = performance.now();
let tick = 0;
let warmed = false;
let next = start;
while (performance.now() - start < SECONDS * 1000) {
  const now = performance.now();
  if (now < next) {
    await sleep(Math.max(0, Math.min(4, next - now)));
    continue;
  }
  next += TICK_DT * 1000;
  tick++;
  if (!warmed && tick > 180) {
    warmed = true;
    (serverRoom as unknown as { resetStats(): void }).resetStats();
  }
  for (const b of bots) {
    for (const e of b.session.tick(script(b, tick)) as GameEvent[]) {
      b.events.set(e.type, (b.events.get(e.type) ?? 0) + 1);
      if (e.type === "damage" && e.attacker === b.session.localId) b.confirmed++;
    }
  }
  // Interpolation accuracy: what observer B renders for A vs the server's rewind pose.
  if (tick % 20 === 0 && tick > 120) {
    for (let k = 0; k < Math.min(4, bots.length - 1); k++) {
      const B = bots[k],
        A = bots[(k + 1 + (tick % (bots.length - 1))) % bots.length];
      if (A === B) continue;
      const rt = (B.session as unknown as { renderTick(): number }).renderTick();
      const seen = B.session.snapshot().players.find((p) => p.id === A.session.localId);
      const truth = (world as unknown as { historyPose(t: number, id: string): HitboxPose | undefined }).historyPose(rt, A.session.localId);
      if (seen && truth && seen.alive && truth.alive) interpErr.push(Math.hypot(seen.pos.x - truth.x, seen.pos.y - truth.y, seen.pos.z - truth.z));
    }
  }
  if (tick % 60 === 0 && tick > 120) {
    for (const b of bots) {
      const s = b.session.netStats();
      corrections.push(s.corrections);
      underruns.push(s.underruns);
      kbps.push(s.kbps);
      pending.push(s.pending);
    }
  }
}

const pct = (arr: number[], p: number) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const total = (type: string) => bots.reduce((a, b) => a + (b.events.get(type) ?? 0), 0);

console.log("\n• results");
const snap0 = bots[0].session.snapshot();
const humansSeen = snap0.players.filter((p) => !p.isBot).length;
check(humansSeen === CLIENTS, `client 1 sees ${humansSeen}/${CLIENTS} humans (+${snap0.players.length - humansSeen} bots)`);
check(world.players.size === snap0.players.length, `server roster ${world.players.size} == client roster ${snap0.players.length}`);
const serverKills = [...world.players.values()].reduce((a, p) => a + p.kills, 0);
const clientKills = snap0.players.reduce((a, p) => a + p.kills, 0);
check(Math.abs(serverKills - clientKills) <= 2, `kills replicated: server ${serverKills}, client ${clientKills}`);
check(total("shot") >= CLIENTS * 5, `shot events delivered/predicted: ${total("shot")}`);
check(total("damage") > 0, `damage events delivered: ${total("damage")} (kill events ${total("kill")}, spawn events ${total("spawn")})`);
const mShots = bots.reduce((a, b) => a + b.shots, 0);
const mHits = bots.reduce((a, b) => a + (b.marksman ? b.confirmed : 0), 0);
check(mShots >= 3 && mHits / mShots >= 0.75, `lag-compensated hit registration: ${mHits}/${mShots} marksman shots confirmed by the server (${mShots ? Math.round((mHits / mShots) * 100) : 0}%)`);
check(interpErr.length >= 5 && pct(interpErr, 95) < 0.06, `interpolation vs server rewind pose: p50 ${(pct(interpErr, 50) * 100).toFixed(1)} cm, p95 ${(pct(interpErr, 95) * 100).toFixed(1)} cm (n=${interpErr.length})`);
check(avg(corrections) < 3, `prediction corrections: avg ${avg(corrections).toFixed(2)}/s per client (p95 ${pct(corrections, 95)})`);
check(avg(underruns) < 0.5, `interpolation underruns: avg ${avg(underruns).toFixed(2)}/s per client`);
check(pct(pending, 95) <= Math.ceil((LATENCY / 1000) * 60) + 14, `unacked inputs p95 ${pct(pending, 95)} (expected ≈ RTT×60 + buffer)`);
check(pct(kbps, 95) < 40, `downstream per client: avg ${avg(kbps).toFixed(1)} KiB/s, p95 ${pct(kbps, 95).toFixed(1)} KiB/s`);
const pings = snap0.players.filter((p) => !p.isBot && p.ping !== undefined).map((p) => p.ping!);
check(pings.length > 0 && avg(pings) < LATENCY + 40, `server-measured ping: avg ${avg(pings).toFixed(0)} ms (simulated RTT ${LATENCY} ms)`);
const st = serverRoom.stats;
check(st.avgTickMs < 2 && st.p99TickMs < 8, `server sim tick: avg ${st.avgTickMs.toFixed(3)} ms, p99 ${st.p99TickMs.toFixed(2)} ms, max ${st.maxTickMs.toFixed(2)} ms (budget 16.7 ms)`);

// Leaving cleans up.
await bots[bots.length - 1].room.leave(true);
await sleep(300 + LATENCY);
check(!world.players.has(bots[bots.length - 1].session.localId), "departed client removed from the simulation");
for (const b of bots.slice(0, -1)) b.session.dispose();
await sleep(200 + LATENCY);
await server.gracefullyShutdown(false);
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ multiplayer net test passed");
process.exit(fail.length ? 1 : 0);
