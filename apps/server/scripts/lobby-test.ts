/**
 * Pre-match lobby test (Create Arena with `lobby: true`):
 *
 *  - the room opens in phase "waiting": no bots, frozen clock, nobody can fire;
 *  - team switches (Msg.Team) are seen by every client; invalid ones are ignored;
 *  - only the host may change settings (Msg.LobbySettings, clamped) or start (Msg.Start);
 *  - mode changes ffa ↔ tdm recolour everyone;
 *  - host Start → live, bots fill the arena balanced across teams, shots go out;
 *  - the host leaves → the next human by join order becomes host (state + listing);
 *  - the match ends (1-3 s time limit) → intermission → back to "waiting" with the
 *    same teams and no bots; the new host can start again.
 *
 * Usage: tsx scripts/lobby-test.ts
 */
import { Client, type Room } from "@colyseus/sdk";
import { Btn, Msg, NET, TEAM_COLORS, teamIndex, type RoomMeta } from "@halogen/shared";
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
  kills: number;
}
interface S {
  phase: string;
  lobby: boolean;
  hostId: string;
  botFill: number;
  botDifficulty: string;
  killLimit: number;
  timeLimit: number;
  timeLeft: number;
  mode: string;
  players: { forEach(cb: (p: P, id: string) => void): void; get(id: string): P | undefined };
}
const st = (r: Room) => r.state as unknown as S;
const list = (r: Room) => {
  const out: (P & { id: string })[] = [];
  st(r).players?.forEach((p, id) => out.push({ id, name: p.name, color: p.color, isBot: p.isBot, kills: p.kills }));
  return out;
};
const colorOf = (r: Room, id: string) => st(r).players?.get(id)?.color ?? -1;
const teamCounts = (r: Room) => {
  const n = [0, 0];
  for (const p of list(r)) {
    const t = teamIndex(p.color);
    if (t >= 0) n[t]++;
  }
  return n;
};

const port = 4700 + Math.floor(Math.random() * 400);
const server = await createGameServer({ serveClient: false });
await server.listen(port);
const endpoint = `ws://127.0.0.1:${port}`;
console.log(`• server :${port}`);

// Lobby channel: watch the arena listing (hostName / phase).
const watcher = await new Client(endpoint).joinOrCreate("lobby", { name: "Watcher" });
const listing = new Map<string, { metadata?: RoomMeta }>();
watcher.onMessage("rooms", (l: { roomId: string; metadata?: RoomMeta }[]) => {
  listing.clear();
  for (const r of l) listing.set(r.roomId, r);
});
watcher.onMessage("+", ([id, data]: [string, { metadata?: RoomMeta }]) => listing.set(id, data));
watcher.onMessage("-", (id: string) => listing.delete(id));
watcher.onMessage("*", () => undefined);

const loadout = { weapon: "vanta" as const };
const host = await new Client(endpoint).create("arena", {
  roomName: "Lobby test",
  mode: "tdm",
  maxHumans: 8,
  killLimit: 50,
  timeLimit: 0,
  lobby: true,
  name: "Host",
  loadout,
});
host.onMessage("*", () => undefined);
const g1 = await new Client(endpoint).joinById(host.roomId, { name: "Gina", loadout });
g1.onMessage("*", () => undefined);
const g2 = await new Client(endpoint).joinById(host.roomId, { name: "Gus", loadout });
g2.onMessage("*", () => undefined);
const clients = [host, g1, g2];
// Shots from g1, as seen by g2.
let shotsSeen = 0;
g2.onMessage(Msg.Event, (batches: { e: { type: string; shooter?: string }[] }[]) => {
  for (const b of batches) for (const e of b.e) if (e.type === "shot" && e.shooter === g1.sessionId) shotsSeen++;
});
const meta = () => listing.get(host.roomId)?.metadata;

/** g1 holds the trigger for `ms` (raw usercmds, as NetworkSession sends them). */
let seq = 0;
const holdFire = async (ms: number) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const cmds = [];
    for (let i = 0; i < 2; i++) cmds.push({ seq: ++seq, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: seq % 2 ? Btn.Fire : 0, slot: 0 });
    g1.send(Msg.Input, { cmds });
    await sleep(33);
  }
};

console.log("\n• waiting room");
check(await waitFor(() => clients.every((c) => list(c).length === 3)), `every client sees 3 players (${list(host).map((p) => p.name).join(", ")})`);
const s0 = st(host);
check(s0.phase === "waiting" && s0.lobby === true, `phase ${s0.phase}, lobby ${s0.lobby}`);
check(list(host).every((p) => !p.isBot), "no bots while waiting");
check(clients.every((c) => st(c).hostId === host.sessionId), "hostId = creator on every client");
check(s0.killLimit === 50 && s0.timeLimit === 0 && s0.mode === "tdm", `lobby settings published (kills ${s0.killLimit}, time ${s0.timeLimit}, ${s0.mode})`);
check(await waitFor(() => meta()?.phase === "waiting" && meta()?.hostName === "Host"), `listing: phase ${meta()?.phase}, hostName ${meta()?.hostName}`);
check(
  colorOf(host, host.sessionId) === TEAM_COLORS[0] && colorOf(host, g1.sessionId) === TEAM_COLORS[1] && colorOf(host, g2.sessionId) === TEAM_COLORS[0],
  "joiners dealt onto alternating teams (red, blue, red)",
);

await holdFire(800);
await sleep(200);
check(shotsSeen === 0, `nobody can fire while waiting (${shotsSeen} shots seen)`);

console.log("\n• teams");
g2.send(Msg.Team, { team: 1 });
check(await waitFor(() => clients.every((c) => colorOf(c, g2.sessionId) === TEAM_COLORS[1])), "Gus → blue, seen by all three clients");
check(await waitFor(() => meta()?.members?.find((m) => m.name === "Gus")?.color === TEAM_COLORS[1]), "listing members carry the new team colour");
g2.send(Msg.Team, { team: 7 });
g2.send(Msg.Team, "red");
g1.send(Msg.Team, { team: 1 }); // already blue: no-op
await sleep(300);
check(colorOf(host, g2.sessionId) === TEAM_COLORS[1] && colorOf(host, g1.sessionId) === TEAM_COLORS[1], "invalid / no-op team messages ignored");

console.log("\n• host-only controls");
g1.send(Msg.Start);
g1.send(Msg.LobbySettings, { timeLimit: 99, mode: "ffa" });
await sleep(400);
check(st(host).phase === "waiting" && st(host).timeLimit === 0 && st(host).mode === "tdm", `non-host Start / LobbySettings ignored (phase ${st(host).phase}, time ${st(host).timeLimit})`);

host.send(Msg.LobbySettings, { mode: "ffa" });
check(
  await waitFor(() => st(g1).mode === "ffa" && list(g1).every((p) => teamIndex(p.color) < 0)),
  `mode → ffa: everyone gets an identity colour (${list(g1).map((p) => "#" + p.color.toString(16)).join(", ")})`,
);
g2.send(Msg.Team, { team: 0 });
await sleep(250);
check(teamIndex(colorOf(host, g2.sessionId)) < 0, "team switch ignored in ffa");
host.send(Msg.LobbySettings, { mode: "tdm" });
check(await waitFor(() => st(g2).mode === "tdm" && teamCounts(g2).join() === "2,1"), `mode → tdm: teams re-dealt ${teamCounts(g2).join("/")}`);
g2.send(Msg.Team, { team: 1 });
g1.send(Msg.Team, { team: 1 });
check(await waitFor(() => colorOf(host, g1.sessionId) === TEAM_COLORS[1] && colorOf(host, g2.sessionId) === TEAM_COLORS[1]), "Gina and Gus on blue, Host red");

host.send(Msg.LobbySettings, { killLimit: 500, timeLimit: 3, mapId: "nowhere", extra: 1 });
check(
  await waitFor(() => st(g1).killLimit === 100 && st(g1).timeLimit === 3),
  `host settings applied and clamped (killLimit ${st(g1).killLimit}, timeLimit ${st(g1).timeLimit})`,
);
check(Math.abs(st(g1).timeLeft - 3) < 0.05 && list(g1).every((p) => !p.isBot), `clock shows the new limit (${st(g1).timeLeft}), still no bots`);
const otherMap = (st(g1) as unknown as { mapId: string }).mapId === "arena" ? "warehouse" : "arena";
host.send(Msg.LobbySettings, { mapId: otherMap });
check(await waitFor(() => (st(g1) as unknown as { mapId: string }).mapId === otherMap && list(g1).length === 3 && st(g1).phase === "waiting"), `host changed the map (${otherMap}); all 3 humans kept, still waiting`);

console.log("\n• start");
const blueBefore = [g1.sessionId, g2.sessionId];
host.send(Msg.Start);
await sleep(400);
check(st(host).phase === "waiting", "Start ignored while members aren't ready");
g1.send(Msg.Ready, { ready: true });
host.send(Msg.Start);
await sleep(400);
check(st(host).phase === "waiting", "Start ignored with one of two members ready");
g2.send(Msg.Ready, { ready: true });
await sleep(150);
host.send(Msg.Start);
check(await waitFor(() => clients.every((c) => st(c).phase === "live")), "host Start → live on every client");
check(await waitFor(() => list(g1).filter((p) => p.isBot).length === 5), `5 bots added (${list(g1).filter((p) => p.isBot).length})`);
const counts = teamCounts(g1);
check(counts[0] + counts[1] === 8 && Math.abs(counts[0] - counts[1]) <= 1, `teams balanced with bots: red ${counts[0]} / blue ${counts[1]}`);
check(await waitFor(() => meta()?.phase === "live" && meta()?.bots === 5), `listing: phase ${meta()?.phase}, bots ${meta()?.bots}`);
g2.send(Msg.Team, { team: 0 });
await holdFire(1000);
check(colorOf(host, g2.sessionId) === TEAM_COLORS[1], "team switch ignored once live");
check(shotsSeen > 0, `shots go out once live (${shotsSeen} seen)`);

console.log("\n• host leaves");
await host.leave(true);
check(await waitFor(() => st(g1).hostId === g1.sessionId && st(g2).hostId === g1.sessionId), "next human by join order (Gina) is host");
check(await waitFor(() => meta()?.hostName === "Gina"), `listing hostName ${meta()?.hostName}`);

console.log("\n• match end → back to the lobby");
check(await waitFor(() => st(g1).phase === "ended", 6000), `3 s time limit → ${st(g1).phase}`);
const endedAt = Date.now();
check(await waitFor(() => st(g1).phase === "waiting", (NET.intermission + 3) * 1000), `after the intermission → ${st(g1).phase} (${((Date.now() - endedAt) / 1000).toFixed(1)} s)`);
check(await waitFor(() => list(g1).every((p) => !p.isBot) && list(g1).length === 2), `bots removed (${list(g1).length} players left)`);
check(blueBefore.every((id) => colorOf(g1, id) === TEAM_COLORS[1]), "humans kept on their teams");
check(Math.abs(st(g1).timeLeft - 3) < 0.05, `clock reset and frozen (${st(g1).timeLeft})`);
check(await waitFor(() => meta()?.phase === "waiting" && meta()?.bots === 0), `listing: phase ${meta()?.phase}, bots ${meta()?.bots}`);
g2.send(Msg.Start);
await sleep(400);
check(st(g1).phase === "waiting", "the old non-host still can't start");
g2.send(Msg.Team, { team: 0 });
check(await waitFor(() => colorOf(g1, g2.sessionId) === TEAM_COLORS[0]), "teams can be reshuffled for the rematch");
g1.send(Msg.Start);
await sleep(300);
check(st(g2).phase === "waiting", "rematch needs the member ready again (ready resets after a match)");
g2.send(Msg.Ready, { ready: true });
await sleep(150);
g1.send(Msg.Start);
check(await waitFor(() => st(g2).phase === "live"), "new host starts the rematch");
check(await waitFor(() => list(g2).filter((p) => p.isBot).length === 6), "bots back for the rematch, filling the mode's size");

// ── Quick play unaffected ────────────────────────────────────────────
console.log("\n• quick-play rooms");
const qp = await new Client(endpoint).create("arena", { roomName: "QP", botFill: 2, name: "Solo", loadout });
qp.onMessage("*", () => undefined);
check(await waitFor(() => st(qp).phase === "live" && list(qp).filter((p) => p.isBot).length === 2), `non-lobby room starts at once (phase ${st(qp).phase}, bots ${list(qp).filter((p) => p.isBot).length})`);
check(st(qp).lobby === false, "lobby flag false");

await qp.leave(true);
await g1.leave(true);
await g2.leave(true);
await watcher.leave(true);
await sleep(200);
await server.gracefullyShutdown(false);
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ lobby test passed");
process.exit(fail.length ? 1 : 0);
