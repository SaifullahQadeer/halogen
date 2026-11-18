// `npm run dev:lan`: Vite dev client reachable from the LAN (vite --host) plus the
// game server in watch mode, in one terminal. Friends on the same Wi-Fi open
// http://<this-machine's-ip>:5173; the client connects to ws://<same-ip>:2567.
// Ctrl+C stops both. No dependencies: plain child processes with prefixed output.
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";

const win = process.platform === "win32";
const npm = win ? "npm.cmd" : "npm";

const procs = [
  { tag: "client", color: 36, args: ["run", "dev", "-w", "@halogen/client", "--", "--host"] },
  { tag: "server", color: 35, args: ["run", "dev", "-w", "@halogen/server"] },
];

let stopping = false;
const children = [];

const prefix = (tag, color) => `\x1b[${color}m[${tag}]\x1b[0m `;
const pipe = (stream, out, tag, color) => {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const l of lines) out.write(prefix(tag, color) + l + "\n");
  });
  stream.on("end", () => buf && out.write(prefix(tag, color) + buf + "\n"));
};

const stopAll = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    if (c.exitCode !== null || !c.pid) continue;
    // npm on Windows runs through cmd.exe: kill the whole tree or node keeps the port.
    if (win) spawnSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" });
    else c.kill("SIGINT");
  }
  setTimeout(() => process.exit(code), 300);
};

for (const p of procs) {
  const child = spawn(npm, p.args, { stdio: ["ignore", "pipe", "pipe"], shell: win, env: { ...process.env, FORCE_COLOR: "1" } });
  pipe(child.stdout, process.stdout, p.tag, p.color);
  pipe(child.stderr, process.stderr, p.tag, p.color);
  child.on("exit", (code) => {
    if (!stopping) {
      console.log(`${prefix(p.tag, p.color)}exited (${code ?? "signal"}), stopping the other process`);
      stopAll(code ?? 1);
    }
  });
  children.push(child);
}

const lan = Object.entries(os.networkInterfaces())
  .flatMap(([iface, list]) => (list ?? []).filter((n) => n.family === "IPv4" && !n.internal && !n.address.startsWith("169.254.")).map((n) => ({ iface, address: n.address })));
console.log("\n[dev:lan] Vite dev client on the LAN + game server (watch). Ctrl+C stops both.");
for (const a of lan) console.log(`[dev:lan] Friends on your network: open http://${a.address}:5173   [${a.iface}]`);
if (!lan.length) console.log("[dev:lan] No LAN address found: connect to Wi-Fi/Ethernet so others can join.");
console.log("[dev:lan] Vite picks the next free port if 5173 is taken: use the Network URL it prints.\n");

process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));
