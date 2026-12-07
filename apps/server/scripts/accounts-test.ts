/**
 * Accounts: guest profiles by token, renaming, Google linking (merging a guest's stats), the HTTP API,
 * and a finished match landing in the career of a player who joined with a token.
 * Usage: tsx scripts/accounts-test.ts
 */
import { Client } from "@colyseus/sdk";
import { Msg } from "@halogen/shared";
import { createGameServer } from "../src/app";
import { ProfileStore } from "../src/http/accounts";

const fail: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${msg}`);
  if (!ok) fail.push(msg);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond: () => boolean, ms = 8000) => {
  const t0 = Date.now();
  while (!cond() && Date.now() - t0 < ms) await sleep(30);
  return cond();
};

console.log("• store");
const s = new ProfileStore(null);
const a = s.create("  Ana<script> ");
check(a.profile.name === "Anascript", `names are cleaned (${a.profile.name})`);
check(s.byTokenValue(a.token)?.id === a.profile.id && s.byTokenValue("x".repeat(30)) === null, "a token finds its profile, a wrong one finds nothing");
const guest = s.create("Guest");
s.record(guest.profile.id, { kills: 4, deaths: 2, wins: 1 });
const g1 = s.signIn("google-1", "Bea", guest.profile);
check(g1.profile.id === guest.profile.id && g1.profile.sub === "google-1", "a guest signing in keeps their profile");
const other = s.create("Other");
s.record(other.profile.id, { kills: 3 });
const g2 = s.signIn("google-1", "Bea", other.profile);
check(g2.profile.id === guest.profile.id && g2.profile.stats.kills === 7, `signing in elsewhere returns the same account and adds the guest's stats (${g2.profile.stats.kills} kills)`);
check(s.view(g2.profile).signedIn === true && !("tokens" in s.view(g2.profile)) && !("sub" in s.view(g2.profile)), "the public view hides tokens and the Google id");

console.log("\n• http");
process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
const server = await createGameServer({ serveClient: false });
const port = 5100 + Math.floor(Math.random() * 400);
await server.listen(port);
const base = `http://127.0.0.1:${port}`;
const post = async (p: string, body: unknown) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
};
const cfg = (await (await fetch(`${base}/api/config`)).json()) as { googleClientId?: string };
check(cfg.googleClientId === "test-client.apps.googleusercontent.com", "the config tells the client the Google client id");
const first = await post("/api/profile", { name: "Cleo" });
check(first.status === 200 && typeof first.json.token === "string" && first.json.profile.name === "Cleo", "a first visit creates a guest profile and a token");
const again = await post("/api/profile", { token: first.json.token, name: "Cleopatra" });
check(again.json.profile.id === first.json.profile.id && again.json.profile.name === "Cleopatra" && !again.json.token, "the token finds the profile and renames it");
const bad = await post("/api/google", { token: first.json.token, credential: "not-a-real-token" });
check(bad.status === 401, `a bad Google credential is refused (${bad.status})`);
check((await post("/api/nowhere", {})).status === 404, "unknown API routes are 404");

console.log("\n• a finished match counts");
const prof = await post("/api/profile", { name: "Dara" });
const loadout = { weapon: "vanta" as const };
const host = await new Client(`ws://127.0.0.1:${port}`).create("arena", { roomName: "Career", mode: "ffa", maxHumans: 4, killLimit: 5, timeLimit: 3, lobby: true, name: "Dara", loadout, token: prof.json.token });
host.onMessage("*", () => undefined);
await sleep(300);
host.send(Msg.Start);
const ended = await waitFor(() => (host.state as unknown as { phase: string }).phase === "ended");
check(ended, "the match ends on its time limit");
await sleep(400);
const after = await post("/api/profile", { token: prof.json.token });
check(after.json.profile.stats.matches === 1, `the match is in the career (${after.json.profile.stats.matches} match)`);
await host.leave(true);

await server.gracefullyShutdown(false);
console.log(fail.length ? `\n✗ ${fail.length} check(s) failed` : "\n✓ accounts test passed");
process.exit(fail.length ? 1 : 0);
