/**
 * Join-to-team-pick test (JoinOptions.pickTeam, PlayerSnapshot.pending, Msg.Deploy):
 *
 *  - a live, full quick-play room (1 human + 11 bots): a joiner with pickTeam stays
 *    pending: listed with their name in the neutral colour, not alive, sees the teams
 *    and the scores, takes no bot's slot, and can neither move nor fire;
 *  - Msg.Deploy { team: 1 } → Team A (blue) on blue's own side, spawn-protected, seen
 *    by everyone; a bot of that team makes room; repeats and non-pending senders are ignored;
 *  - a quick-play joiner (no pickTeam) still spawns at once;
 *  - a results-screen ("ended") join is pending too and Deploy without a team takes the
 *    smaller team;
 *  - a lobby room: pickTeam is ignored while "waiting"; a pending joiner of its live match
 *    is taken onto a team when the room returns to the lobby.
 *
 * Usage: tsx scripts/join-test.ts
 */
import { Client, type Room } from "@colyseus/sdk";
import { Btn, getMap, Msg, NET, NET_FLAG, PENDING_COLOR, Q, TEAM_COLORS, teamIndex, unpackSelf, type RoomMeta } from "@halogen/shared";
import { createGameServer } from "../src/app";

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

interface P {
  name: string;
  color: number;
  isBot: boolean;
  flags: number;
  x: number;
  y: number;
}
interface S {
  phase: string;
  mapId: string;
  scoreA: number;
  scoreB: number;
  players: { forEach(cb: (p: P, id: string) => void): void; get(id: string): P | undefined };
}
const st = (r: Room) => r.state as unknown as S;
const pl = (r: Room, id: string) => st(r).players?.get(id);
const list = (r: Room) => {
  const out: (P & { id: string })[] = [];
  st(r).players?.forEach((p, id) => out.push({ id, name: p.name, color: p.color, isBot: p.isBot, flags: p.flags, x: p.x, y: p.y }));
  return out;
};
const flag = (r: Room, id: string, f: number) => ((pl(r, id)?.flags ?? 0) & f) !== 0;
const bots = (r: Room) => list(r).filter((p) => p.isBot).length;
const teamCounts = (r: Room) => {
  const n = [0, 0];
  for (const p of list(r)) {
    const t = teamIndex(p.color);
    if (t >= 0) n[t]++;
  }
  return n;
};
/** Team 0 (red) holds the west half unless the map puts it east; blue the other. */
const onHomeSide = (r: Room, id: string) => {
  const p = pl(r, id);
  if (!p) return false;
  const t = teamIndex(p.color);
  const redWest = getMap(st(r).mapId).redSide !== "east";
  const x = p.x / Q.pos;
  return t >= 0 && ((t === 0) === redWest ? x < -2 : x > 2);
};

const port = 5500 + Math.floor(Math.random() * 300);
const server = await createGameServer({ serveClient: false });
await server.listen(port);
const endpoint = `ws://127.0.0.1:${port}`;
console.log(`• server :${port}`);

const watcher = await new Client(endpoint).joinOrCreate("lobby", { name: "Watcher" });
const listing = new Map<string, { metadata?: RoomMeta }>();
watcher.onMessage("rooms", (l: { roomId: string; metadata?: RoomMeta }[]) => {
  listing.clear();
  for (const r of l) listing.set(r.roomId, r);
});
watcher.onMessage("+", ([id, data]: [string, { metadata?: RoomMeta }]) => listing.set(id, data));
watcher.onMessage("-", (id: string) => listing.delete(id));
watcher.onMessage("*", () => undefined);

const loadout = { primary: "vanta" as const, secondary: "sting" as const };
const opened: Room[] = [];
const open = (r: Room) => {
  r.onMessage("*", () => undefined);
  opened.push(r);
  return r;
};

// ── Live, full room ──────────────────────────────────────────────────
console.log("\n• live room, joiner picks a team");
const host = open(await new Client(endpoint).create("arena", { roomName: "Alpha", mode: "tdm", botFill: 11, botDifficulty: "hard", killLimit: 100, timeLimit: 0, name: "Usama", loadout }));
const meta = () => listing.get(host.roomId)?.metadata;
check(await waitFor(() => st(host).phase === "live" && bots(host) === 11), `room live and full (${list(host).length} players, ${bots(host)} bots)`);
await waitFor(() => st(host).scoreA + st(host).scoreB > 0, 8000); // let the bots score a little

let hostShotsByJ = 0;
const spawnsSeenByHost: string[] = [];
host.onMessage(Msg.Event, (batches: { e: { type: string; shooter?: string; player?: string }[] }[]) => {
  for (const b of batches)
    for (const e of b.e) {
      if (e.type === "shot" && e.shooter === joiner?.sessionId) hostShotsByJ++;
      if (e.type === "spawn" && e.player) spawnsSeenByHost.push(e.player);
    }
});
let joiner: Room | undefined;
const j = open(await new Client(endpoint).joinById(host.roomId, { name: "uMAR123", loadout, pickTeam: true }));
joiner = j;
let selfAlive = -1;
let selfAck = 0;
j.onMessage(Msg.Self, (a: number[]) => {
  const s = unpackSelf(a);
  if (s) {
    selfAlive = s.alive ? 1 : 0;
    selfAck = s.ack;
  }
});
const J = j.sessionId;
check(await waitFor(() => !!pl(j, J) && !!pl(host, J)), "joiner listed on both clients");
check(flag(j, J, NET_FLAG.pending) && flag(host, J, NET_FLAG.pending), "pending flag reaches the joiner and the others");
check(!flag(j, J, NET_FLAG.alive) && pl(j, J)?.name === "uMAR123", `not alive, named (${pl(j, J)?.name})`);
check(pl(host, J)?.color === PENDING_COLOR, "neutral colour: on neither team");
check(bots(host) === 11, `no bot retired while pending (${bots(host)} bots)`);
const [ra, rb] = teamCounts(j);
check(ra === 6 && rb === 6, `joiner sees both teams (red ${ra} / blue ${rb})`);
check(await waitFor(() => st(j).scoreA === st(host).scoreA && st(j).scoreB === st(host).scoreB), `joiner sees the live team scores (${st(j).scoreA}:${st(j).scoreB})`);
check(await waitFor(() => meta()?.members?.some((m) => m.name === "uMAR123" && m.color === PENDING_COLOR) === true), "listing members carry the pending joiner (neutral colour)");

// Pending: commands are acknowledged but nothing moves or fires.
let seq = 0;
const y0 = pl(host, J)?.y ?? 0;
const t0 = Date.now();
while (Date.now() - t0 < 1000) {
  const cmds = [];
  for (let i = 0; i < 2; i++) cmds.push({ seq: ++seq, moveX: 0, moveZ: -1, yaw: 0, pitch: 0, buttons: (seq % 2 ? Btn.Fire : 0) | Btn.Sprint, slot: 0 });
  j.send(Msg.Input, { cmds });
  await sleep(33);
}
await sleep(300);
check(hostShotsByJ === 0, `pending player can't fire (${hostShotsByJ} shots seen)`);
check(pl(host, J)?.y === y0 && !flag(host, J, NET_FLAG.alive) && flag(host, J, NET_FLAG.pending), "pending player doesn't move, spawn or respawn");
check(selfAlive === 0 && selfAck > 0, `Self state: not alive, inputs acknowledged (ack ${selfAck})`);

// Non-pending senders are ignored.
const hostColor = pl(host, host.sessionId)?.color;
host.send(Msg.Deploy, { team: teamIndex(hostColor ?? 0) === 0 ? 1 : 0 });
await sleep(250);
check(pl(host, host.sessionId)?.color === hostColor, "Deploy from a player already in the match is ignored");

j.send(Msg.Deploy, { team: 1 });
check(await waitFor(() => flag(host, J, NET_FLAG.alive) && !flag(host, J, NET_FLAG.pending)), "Deploy → joiner spawns, no longer pending");
check(pl(host, J)?.color === TEAM_COLORS[1] && pl(j, J)?.color === TEAM_COLORS[1], "on Team A (blue), seen by both");
check(onHomeSide(host, J), `spawned on blue's own side (x ${((pl(host, J)?.x ?? 0) / Q.pos).toFixed(1)})`);
check(await waitFor(() => spawnsSeenByHost.includes(J)), "others get the spawn event");
check(await waitFor(() => selfAlive === 1), "Self state alive (prediction can start)");
check(await waitFor(() => bots(host) === 10), `a bot made room (${bots(host)} bots)`);
const [ca, cb] = teamCounts(host);
check(ca === 6 && cb === 6, `teams still balanced (red ${ca} / blue ${cb})`);
j.send(Msg.Deploy, { team: 0 });
j.send(Msg.Deploy, { team: 0 });
await sleep(300);
check(pl(host, J)?.color === TEAM_COLORS[1], "repeat Deploy ignored");

// ── Quick play ───────────────────────────────────────────────────────
console.log("\n• quick-play joiner");
const qp = open(await new Client(endpoint).joinById(host.roomId, { name: "Quick", loadout }));
const QP = qp.sessionId;
check(await waitFor(() => flag(host, QP, NET_FLAG.alive)), "joiner without pickTeam spawns at once");
check(!flag(host, QP, NET_FLAG.pending) && teamIndex(pl(host, QP)?.color ?? 0) >= 0, "not pending, on a team");
check(await waitFor(() => bots(host) === 9), `a bot made room (${bots(host)} bots)`);

// ── Results screen ───────────────────────────────────────────────────
console.log("\n• join on the results screen");
const short = open(await new Client(endpoint).create("arena", { roomName: "Short", mode: "tdm", botFill: 2, timeLimit: 1, name: "Ender", loadout }));
check(await waitFor(() => st(short).phase === "ended", 4000), `1 s match → ${st(short).phase}`);
const late = open(await new Client(endpoint).joinById(short.roomId, { name: "Late", loadout, pickTeam: true }));
check(await waitFor(() => flag(short, late.sessionId, NET_FLAG.pending)), "joiner on the results screen is pending");
const [sa, sb] = teamCounts(short);
late.send(Msg.Deploy, { team: 9 });
check(await waitFor(() => flag(short, late.sessionId, NET_FLAG.alive)), "Deploy works on the results screen");
const expectTeam = sa <= sb ? 0 : 1;
check(teamIndex(pl(short, late.sessionId)?.color ?? 0) === expectTeam, `invalid team → the smaller team (${expectTeam === 1 ? "blue" : "red"}; was ${sa}/${sb})`);

// ── Lobby rooms ──────────────────────────────────────────────────────
console.log("\n• lobby room");
const lh = open(await new Client(endpoint).create("arena", { roomName: "Lobby", mode: "tdm", botFill: 2, timeLimit: 2, lobby: true, name: "LHost", loadout }));
const early = open(await new Client(endpoint).joinById(lh.roomId, { name: "Early", loadout, pickTeam: true }));
check(await waitFor(() => !!pl(lh, early.sessionId) && st(lh).phase === "waiting"), "joined the waiting lobby");
check(!flag(lh, early.sessionId, NET_FLAG.pending) && flag(lh, early.sessionId, NET_FLAG.alive), "pickTeam ignored while waiting (normal lobby member)");
check(teamIndex(pl(lh, early.sessionId)?.color ?? 0) >= 0, "dealt onto a team");
early.send(Msg.Ready, { ready: true });
await sleep(150);
lh.send(Msg.Start);
check(await waitFor(() => st(lh).phase === "live"), "host starts");
const mid = open(await new Client(endpoint).joinById(lh.roomId, { name: "Mid", loadout, pickTeam: true }));
check(await waitFor(() => flag(lh, mid.sessionId, NET_FLAG.pending)), "joiner of the live lobby match is pending");
check(await waitFor(() => st(lh).phase === "ended", 4000), "match ends");
check(flag(lh, mid.sessionId, NET_FLAG.pending), "still pending on the results screen");
check(await waitFor(() => st(lh).phase === "waiting", (NET.intermission + 3) * 1000), "back to the lobby after the intermission");
check(
  await waitFor(() => !flag(lh, mid.sessionId, NET_FLAG.pending) && flag(lh, mid.sessionId, NET_FLAG.alive) && teamIndex(pl(lh, mid.sessionId)?.color ?? 0) >= 0),
  "pending joiner taken onto a team in the lobby",
);
const lc = teamCounts(lh);
check(lc[0] + lc[1] === 3 && Math.abs(lc[0] - lc[1]) <= 1, `lobby teams ${lc[0]}/${lc[1]}`);

for (const r of opened) await r.leave(true).catch(() => undefined);
await watcher.leave(true);
await sleep(200);
await server.gracefullyShutdown(false);
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ join test passed");
process.exit(fail.length ? 1 : 0);
