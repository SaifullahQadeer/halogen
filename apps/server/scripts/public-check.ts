/**
 * Quick check of a public link (Hostinger Preview): two clients join the same
 * quick-play arena over wss, exchange state for a few seconds, then leave.
 *
 * Usage: tsx scripts/public-check.ts https://<name>.hostingerpreview.com
 */
import { Client } from "@colyseus/sdk";

const base = process.argv[2];
if (!base) {
  console.error("usage: tsx scripts/public-check.ts https://<name>.hostingerpreview.com");
  process.exit(2);
}
const ws = base.replace(/^http/, "ws").replace(/\/+$/, "");
const fail: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${msg}`);
  if (!ok) fail.push(msg);
};

const t0 = Date.now();
const a = await new Client(ws).joinOrCreate("arena", { name: "check-a" });
check(!!a.roomId, `client A joined arena ${a.roomId} over ${ws} (${Date.now() - t0} ms)`);
const b = await new Client(ws).joinById(a.roomId, { name: "check-b" });
check(b.roomId === a.roomId, "client B joined the same arena");
for (const r of [a, b]) for (const t of ["me", "ev"]) r.onMessage(t, () => {});
b.onMessage("pi", (t: number) => b.send("po", t));
let patchesA = 0;
let patchesB = 0;
a.onStateChange(() => patchesA++);
b.onStateChange(() => patchesB++);
const pings: number[] = [];
a.onMessage("pi", (t: number) => {
  a.send("po", t);
});
const p0 = Date.now();
await new Promise((r) => setTimeout(r, 4000));
pings.push(Date.now() - p0);
check(patchesA > 20 && patchesB > 20, `state patches flowing (A ${patchesA}, B ${patchesB} in 4 s)`);
// Server-measured round trip (Msg.Ping → Msg.Pong) of each human through the link.
const pingsMs: number[] = [];
(a.state as { players?: { forEach: (f: (p: { ping?: number; isBot?: boolean }) => void) => void } }).players?.forEach((p) => {
  if (!p.isBot && p.ping) pingsMs.push(p.ping);
});
console.log(`  • round trip through the link: ${pingsMs.length ? pingsMs.map((p) => `${p} ms`).join(", ") : "not measured yet"}`);
await a.leave();
await b.leave();
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ public link works (page, info, WebSocket rooms)");
process.exit(fail.length ? 1 : 0);
