import { createGameServer } from "./app";
import { lanAddresses, setLanReachable } from "./http/info";

if (process.argv.includes("--production")) process.env.NODE_ENV = "production";

const port = Number(process.env.PORT ?? 2567);
/**
 * Default: every interface, so friends on the same Wi-Fi can join at
 * http://<lan-ip>:2567. HOST=127.0.0.1 keeps it on this machine (the Hostinger
 * Preview tunnel works either way).
 */
const host = process.env.HOST?.trim() || undefined;
const loopback = host === "localhost" || host === "::1" || /^127\./.test(host ?? "");
setLanReachable(!loopback);
const server = await createGameServer();
try {
  // Colyseus' listen() never settles when the bind fails, so race it against the socket error.
  await Promise.race([
    server.listen(port, host),
    new Promise((_, reject) => server.httpServer.once("error", reject)),
  ]);
} catch (err) {
  const code = (err as { code?: string }).code;
  if (code === "EADDRINUSE") console.error(`[halogen] port ${port} is already in use: is another HALOGEN server running? (set PORT=<n> to use another port)`);
  else console.error("[halogen] could not start the server:", err);
  process.exit(1);
}

const clientServed = server.clientServed();
const lines = [`[halogen] arena server listening on ${host ?? "all interfaces"} port ${port} (ws + http)`];
if (clientServed) lines.push(`  This machine:  http://localhost:${port}`);
else lines.push(`  Game client not built: run "npm run host" (or "npm run build") to serve it from this port.`);
if (!loopback) {
  const lan = lanAddresses();
  for (const a of lan) {
    const where = clientServed ? `http://${a.address}:${port}` : `ws://${a.address}:${port} (server URL for the dev client)`;
    lines.push(`  Same Wi-Fi / LAN:  ${where}   [${a.iface}${a.virtual ? ", virtual adapter" : ""}]`);
  }
  if (lan.length) lines.push(`  If friends can't connect, allow Node.js through Windows Firewall on Private networks.`);
  else lines.push(`  No LAN address found: connect this machine to Wi-Fi/Ethernet so others on the network can join.`);
}
lines.push(`  Anywhere (internet):  npm run share  (Hostinger Preview link)`);
console.log(lines.join("\n"));

const shutdown = async () => {
  await server.gracefullyShutdown(false);
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
