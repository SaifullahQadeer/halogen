/**
 * Drop/reconnect: abruptly kill a client's socket mid-match and verify the
 * SDK reconnects into the same seat (same player, same score) and that its
 * input stream resumes.
 */
import { matchMaker } from "@colyseus/core";
import { Client } from "@colyseus/sdk";
import { Msg, emptyInput, unpackSelf, type GameWorld } from "@halogen/shared";
import { createGameServer } from "../src/app";

const port = 3900 + Math.floor(Math.random() * 300);
const server = await createGameServer();
await server.listen(port);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const room = await new Client(`ws://localhost:${port}`).create("arena", { botFill: 2, name: "Dropper" });
const serverRoom = matchMaker.getLocalRoomById(room.roomId) as unknown as { world: GameWorld; clients: { sessionId: string; ref?: { terminate?: () => void } }[] };
const world = serverRoom.world;
let ack = 0;
let reconnected = false;
let dropped = false;
room.onMessage(Msg.Self, (a: number[]) => (ack = unpackSelf(a)?.ack ?? ack));
room.onMessage("*", () => undefined);
room.onDrop(() => (dropped = true));
room.onReconnect(() => (reconnected = true));

let seq = 0;
const send = (n: number) => {
  for (let i = 0; i < n; i++) room.send(Msg.Input, { cmds: [{ ...emptyInput(++seq), moveZ: 1 }] });
};
send(30);
await sleep(6000); // the SDK only auto-reconnects rooms that have been up > 5 s
const id = room.sessionId;
const before = world.players.get(id);
const ackBefore = ack;
console.log(`• joined as ${id}, ack ${ackBefore}`);

// Simulate a network failure: kill the server-side socket with no close handshake (client sees 1006).
const sc = [...serverRoom.clients].find((c) => c.sessionId === room.sessionId);
if (!sc?.ref?.terminate) console.log("• cannot reach server socket to terminate");
sc?.ref?.terminate?.();
await sleep(400);
const heldDuringDrop = world.players.has(id);
for (let i = 0; i < 40 && !reconnected; i++) await sleep(250);
await sleep(300);
send(30);
await sleep(800);
const after = world.players.get(id);
console.log(`• dropped=${dropped} seatHeld=${heldDuringDrop} reconnected=${reconnected} samePlayer=${after === before} ack ${ackBefore} → ${ack}`);
const ok = dropped && heldDuringDrop && reconnected && after === before && ack > ackBefore;
console.log(ok ? "✓ reconnect test passed" : "✗ reconnect test failed");
await room.leave(true).catch(() => undefined);
await server.gracefullyShutdown(false);
process.exit(ok ? 0 : 1);
