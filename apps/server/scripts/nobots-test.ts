/**
 * Private group "Bots: None": a host and one friend play TDM one against one, with no bots; switching
 * back to "Auto" fills the mode again. Usage: tsx scripts/nobots-test.ts
 */
import { Client, type Room } from "@colyseus/sdk";
import { LOADOUT_WEAPONS, Msg, WEAPONS, type WeaponId } from "@halogen/shared";

const WEAPON_IDS = Object.keys(WEAPONS) as WeaponId[];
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
interface S {
  rules: string;
  maxHealth: number;
  phase: string;
  botsOff: boolean;
  players: { forEach(cb: (p: { isBot: boolean; color: number; weapon: number }, id: string) => void): void; get(id: string): { weapon: number } | undefined };
}
const st = (r: Room) => r.state as unknown as S;
const count = (r: Room) => {
  const n = { humans: 0, bots: 0 };
  st(r).players?.forEach((p) => (p.isBot ? n.bots++ : n.humans++));
  return n;
};

const port = 4700 + Math.floor(Math.random() * 400);
const server = await createGameServer({ serveClient: false });
await server.listen(port);
const endpoint = `ws://127.0.0.1:${port}`;
const loadout = { weapon: "vanta" as const };

const play = async (off: boolean) => {
  const host = await new Client(endpoint).create("arena", { roomName: "Duel", mode: "tdm", maxHumans: 8, killLimit: 25, timeLimit: 0, lobby: true, private: true, name: "Host", loadout });
  host.onMessage("*", () => undefined);
  const friend = await new Client(endpoint).joinById(host.roomId, { name: "Friend", loadout });
  friend.onMessage("*", () => undefined);
  await waitFor(() => count(host).humans === 2);
  if (off) host.send(Msg.LobbySettings, { botFill: 0 });
  else {
    host.send(Msg.LobbySettings, { botFill: 0 });
    await waitFor(() => st(host).botsOff);
    host.send(Msg.LobbySettings, { botFill: -1 });
  }
  await waitFor(() => st(host).botsOff === off);
  check(st(host).botsOff === off && st(friend).botsOff === off, `botsOff = ${off} reaches the host and the friend`);
  friend.send(Msg.LobbySettings, { botFill: off ? -1 : 0 });
  await sleep(200);
  check(st(host).botsOff === off, "a non-host cannot change the bots");
  if (off) {
    // Match rules: host only; reach everyone; One Shot + Double health.
    const normal = st(host).rules;
    friend.send(Msg.LobbySettings, { rules: "3" + normal.slice(1) });
    await sleep(200);
    check(st(host).rules === normal, "a non-host cannot change the rules");
    host.send(Msg.LobbySettings, { rules: "3" + normal.slice(1, 4) + "2" + normal.slice(5) });
    await waitFor(() => st(host).rules[0] === "3");
    check(st(friend).rules[0] === "3" && st(friend).rules[4] === "2" && st(friend).maxHealth === 200, `rules reach the friend (${st(friend).rules}, max health ${st(friend).maxHealth})`);
    host.send(Msg.LobbySettings, { rules: "garbage" });
    await sleep(200);
    check(/^\d+$/.test(st(host).rules) && st(host).rules.length === normal.length, "a malformed rules string falls back to normal values");
    host.send(Msg.LobbySettings, { rules: normal });
    await waitFor(() => st(host).rules === normal);
  }
  friend.send(Msg.Ready, { ready: true });
  await sleep(150);
  host.send(Msg.Start);
  check(await waitFor(() => st(host).phase === "live"), "the match starts");
  await sleep(300);
  const n = count(host);
  if (off) {
    // Keys 1-5 / wheel: the wanted gun travels with the input and the server swaps it.
    const want = LOADOUT_WEAPONS.indexOf("lance");
    let seq = 0;
    for (let i = 0; i < 20; i++) {
      friend.send(Msg.Input, { cmds: [{ seq: ++seq, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0, weapon: want }] });
      await sleep(33);
    }
    await sleep(200);
    const got = WEAPON_IDS[st(host).players.get(friend.sessionId)?.weapon ?? -1];
    check(got === "lance", `the server swaps the friend's gun on request (${got})`);
  }
  await friend.leave(true);
  await host.leave(true);
  return n;
};

console.log("\n• Bots: None");
const none = await play(true);
check(none.humans === 2 && none.bots === 0, `TDM with two players and no bots (${none.humans} humans, ${none.bots} bots)`);
console.log("\n• Bots: Auto");
const auto = await play(false);
check(auto.humans === 2 && auto.bots > 0, `Auto fills the mode again (${auto.humans} humans, ${auto.bots} bots)`);

await server.gracefullyShutdown(false);
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ no-bots test passed");
process.exit(fail.length ? 1 : 0);
