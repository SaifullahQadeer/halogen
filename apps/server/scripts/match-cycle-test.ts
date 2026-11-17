/**
 * Verifies the online match lifecycle: live → kill limit reached → ended with
 * an intermission countdown → automatic restart with scores reset.
 * Bots play the match (low kill limit, elite difficulty) while a client watches.
 */
import { Client } from "@colyseus/sdk";
import { NET } from "@halogen/shared";
import { createGameServer } from "../src/app";

const port = 3600 + Math.floor(Math.random() * 300);
const server = await createGameServer();
await server.listen(port);
const room = await new Client(`ws://localhost:${port}`).create("arena", { roomName: "Cycle", botFill: 11, botDifficulty: "hard", killLimit: 5, timeLimit: 0, name: "Watcher" });
// The watcher just idles; the server holds it in place (no inputs).
room.onMessage("*", () => undefined);

type S = { phase: string; nextMatchIn: number; winnerId: string; players: Map<string, { kills: number }> };
const st = () => room.state as unknown as S;
const t0 = Date.now();
let endedAt = 0;
const countdown: number[] = [];
let restarted = false;
let resetOk = false;
let winnerSeen = "";
while (Date.now() - t0 < 180_000) {
  await new Promise((r) => setTimeout(r, 250));
  const s = st();
  if (s.phase === "ended") {
    if (!endedAt) endedAt = Date.now();
    winnerSeen ||= s.winnerId;
    countdown.push(Math.round(s.nextMatchIn * 10) / 10);
  } else if (endedAt) {
    restarted = true;
    resetOk = [...s.players.values()].every((p) => p.kills <= 1);
    break;
  }
}
const decreasing = countdown.length > 4 && countdown[0] > NET.intermission - 1.5 && countdown.every((v, i) => i === 0 || v <= countdown[i - 1]);
const lasted = endedAt ? (Date.now() - endedAt) / 1000 : 0;
console.log(`• match ended after ${((endedAt - t0) / 1000).toFixed(0)} s, winner ${winnerSeen || "?"}`);
console.log(`• intermission countdown samples: ${countdown.slice(0, 4).join(", ")} … ${countdown.slice(-3).join(", ")} (lasted ${lasted.toFixed(1)} s)`);
const ok = endedAt > 0 && !!winnerSeen && decreasing && restarted && resetOk && Math.abs(lasted - NET.intermission) < 1.5;
console.log(ok ? "✓ match cycle test passed" : `✗ match cycle failed (ended=${!!endedAt} winner=${!!winnerSeen} countdown=${decreasing} restarted=${restarted} reset=${resetOk})`);
await room.leave(true);
await server.gracefullyShutdown(false);
process.exit(ok ? 0 : 1);
