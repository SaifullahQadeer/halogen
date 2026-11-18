// `npm run share`: build the client, start the game server (client + WebSocket on
// one port, this machine only) and open a Hostinger Preview tunnel to it, so
// anyone can join at https://<random>.hostingerpreview.com while this runs.
// The link is written to apps/server/.public-url so the Online tab's "Invite
// friends" box shows it. Ctrl+C stops the tunnel and the server.
//
// Needs the Hostinger CLI on PATH (https://github.com/hostinger/api-cli/releases,
// check with `hostinger version`); the first run opens a browser sign-in.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.PORT ?? 2567);
const urlFile = path.join(root, "apps", "server", ".public-url");
const win = process.platform === "win32";

// On PATH, else the default install folder (a terminal opened before the install doesn't see the new PATH).
const installed = win && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "hostinger", "hostinger.exe") : "";
const cli = spawnSync("hostinger", ["version"], { shell: win, stdio: "ignore" }).status === 0 ? "hostinger" : installed && fs.existsSync(installed) ? installed : "";
if (!cli) {
  console.error(
    [
      "[share] The Hostinger CLI isn't installed (or isn't on PATH).",
      "  1. Download the Windows archive from https://github.com/hostinger/api-cli/releases",
      "  2. Extract it to %LOCALAPPDATA%\Programs\hostinger (or anywhere on your PATH)",
      "  3. Check with: hostinger version",
      "  Then run npm run share again.",
    ].join("\n"),
  );
  process.exit(1);
}

if (!process.argv.includes("--no-build")) {
  console.log("[share] building the client…");
  const b = spawnSync("npm", ["run", "build"], { cwd: root, shell: win, stdio: "inherit" });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

fs.rmSync(urlFile, { force: true });
const children = [];
const stop = (code = 0) => {
  fs.rmSync(urlFile, { force: true });
  for (const c of children) if (!c.killed) c.kill();
  setTimeout(() => process.exit(code), 300);
};
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

const server = spawn("npm", ["run", "serve", "-w", "@halogen/server"], { cwd: root, shell: win, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" } });
children.push(server);
server.on("exit", (code) => {
  console.error(`[share] game server stopped (${code})`);
  stop(code ?? 1);
});

// Wait until the server answers before opening the tunnel.
const deadline = Date.now() + 30_000;
for (;;) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/__halogen/info`);
    if (r.ok) break;
  } catch {
    /* not up yet */
  }
  if (Date.now() > deadline) {
    console.error("[share] the game server didn't start within 30 s");
    stop(1);
  }
  await new Promise((r) => setTimeout(r, 400));
}

console.log(`[share] opening Hostinger Preview for http://127.0.0.1:${port} …`);
const tunnel = spawn(cli === "hostinger" ? "hostinger" : `"${cli}"`, ["preview", "--url", `http://127.0.0.1:${port}`, "--json"], { cwd: root, shell: win, stdio: ["inherit", "pipe", "inherit"] });
children.push(tunnel);
let shown = false;
let buf = "";
tunnel.stdout.on("data", (chunk) => {
  buf += chunk.toString();
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const m = line.match(/https:\/\/[a-z0-9-]+\.hostingerpreview\.com/i);
    if (m && !shown) {
      shown = true;
      fs.writeFileSync(urlFile, m[0]);
      console.log(["", "  ┌───────────────────────────────────────────────────────────────────────────┐", `    HALOGEN is live:  ${m[0]}`, "    Send this link to your friends. It works while this window stays open.", "  └───────────────────────────────────────────────────────────────────────────┘", ""].join("\n"));
    } else if (!m) {
      console.log(`[preview] ${line}`);
    }
  }
});
tunnel.on("exit", (code) => {
  if (code === 77) console.error(`[share] Not signed in to Hostinger. Run once:  ${cli === "hostinger" ? "hostinger" : `"${cli}"`} auth login   (opens your browser), then npm run share again.`);
  else if (code === 78) console.error("[share] Hostinger took this Preview down.");
  console.error(`[share] Hostinger Preview stopped (${code})`);
  stop(code ?? 0);
});
