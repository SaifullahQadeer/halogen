/**
 * Private group test (Home › Create private group):
 *
 *  - a private lobby arena is hidden from quick play, but joinable by id;
 *  - the host's lobby-channel "status" marks them busy in everyone's presence list;
 *  - "invite" reaches only the invited player, with the host's name and the room id;
 *    self-invites, unknown targets, bad room ids and repeats within 3 s are dropped;
 *  - the host moves a member between teams (Msg.AssignTeam); a non-host can't.
 *
 * Usage: tsx scripts/group-test.ts
 */
import { Client, type Room } from "@colyseus/sdk";
import { Msg, TEAM_COLORS, teamIndex, type GroupInvite, type PresenceEntry } from "@halogen/shared";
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
const quiet = (r: Room) => {
  for (const t of [Msg.Self, Msg.Event, Msg.Ping, "rooms", "+", "-"]) r.onMessage(t, () => {});
};
const colorOf = (r: Room, id: string) => (r.state as { players?: { get(id: string): { color: number } | undefined } }).players?.get(id)?.color ?? -1;

const port = 4700 + Math.floor(Math.random() * 300);
const server = await createGameServer();
await server.listen(port);
const url = `ws://127.0.0.1:${port}`;

// Lobby channel: host H and two others (B invited, C not).
const lobby = async (name: string) => {
  const c = new Client(url);
  const r = await c.joinOrCreate("lobby", { name });
  quiet(r);
  const s = { client: c, room: r, presence: [] as PresenceEntry[], invites: [] as GroupInvite[] };
  r.onMessage("presence", (l: PresenceEntry[]) => (s.presence = l));
  r.onMessage("invite", (i: GroupInvite) => s.invites.push(i));
  return s;
};
const H = await lobby("Host");
const B = await lobby("Bravo");
const C = await lobby("Charlie");
check(await waitFor(() => H.presence.length === 3 && B.presence.length === 3), "presence lists all three");

console.log("\n• private group");
const group = await H.client.create("arena", { roomName: "Host group", mode: "tdm", maxHumans: 8, botFill: 2, botDifficulty: "normal", killLimit: 25, timeLimit: 480, lobby: true, private: true, name: "Host" });
quiet(group);
check(await waitFor(() => (group.state as { phase?: string }).phase === "waiting"), "private group opens in the waiting lobby");
H.room.send("status", { group: group.roomId });
check(await waitFor(() => B.presence.find((p) => p.id === H.room.sessionId)?.group === group.roomId), "host shows as in a group in others' presence");

// Quick play must not land in the private group.
const qp = await new Client(url).joinOrCreate("arena", { name: "Rando" });
quiet(qp);
check(qp.roomId !== group.roomId, `quick play went elsewhere (${qp.roomId} ≠ ${group.roomId})`);
await qp.leave();

console.log("\n• invites");
H.room.send("invite", { to: B.room.sessionId, roomId: group.roomId });
check(await waitFor(() => B.invites.length === 1), "invited player receives the invite");
const inv = B.invites[0];
check(!!inv && inv.fromName === "Host" && inv.roomId === group.roomId && inv.fromId === H.room.sessionId, `invite carries host name and room (${JSON.stringify(inv)})`);
await sleep(300);
check(C.invites.length === 0, "nobody else gets it");
H.room.send("invite", { to: B.room.sessionId, roomId: group.roomId });
H.room.send("invite", { to: H.room.sessionId, roomId: group.roomId });
H.room.send("invite", { to: "nobody", roomId: group.roomId });
H.room.send("invite", { to: C.room.sessionId, roomId: "../bad id!" });
await sleep(400);
check(B.invites.length === 1 && H.invites.length === 0 && C.invites.length === 0, "repeat within 3 s, self, unknown and bad ids are dropped");

const member = await B.client.joinById(inv.roomId, { name: "Bravo", pickTeam: true });
quiet(member);
check(await waitFor(() => colorOf(group, member.sessionId) >= 0), "invited player joined the private group by id");

console.log("\n• host assigns teams");
const before = teamIndex(colorOf(group, member.sessionId));
const target = (before === 0 ? 1 : 0) as 0 | 1;
member.send(Msg.AssignTeam, { player: group.sessionId, team: teamIndex(colorOf(group, group.sessionId)) === 0 ? 1 : 0 });
await sleep(300);
const hostTeam = teamIndex(colorOf(group, group.sessionId));
group.send(Msg.AssignTeam, { player: member.sessionId, team: target });
check(await waitFor(() => teamIndex(colorOf(group, member.sessionId)) === target), `host moved the member to team ${target} (colour ${colorOf(group, member.sessionId).toString(16)} = ${TEAM_COLORS[target].toString(16)})`);
check(teamIndex(colorOf(group, group.sessionId)) === hostTeam, "a non-host's AssignTeam was ignored (host kept their team)");
group.send(Msg.AssignTeam, { player: "nobody", team: 0 });
group.send(Msg.AssignTeam, { player: member.sessionId, team: 7 });
await sleep(300);
check(teamIndex(colorOf(group, member.sessionId)) === target, "invalid assignments are ignored");

H.room.send("status", { group: null });
check(await waitFor(() => !B.presence.find((p) => p.id === H.room.sessionId)?.group), "clearing status removes the group flag");

for (const r of [member, group, H.room, B.room, C.room]) await r.leave().catch(() => undefined);
await server.gracefullyShutdown(false);
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ group test passed");
process.exit(fail.length ? 1 : 0);
