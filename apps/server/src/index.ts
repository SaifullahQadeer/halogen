import { createGameServer } from "./app";
import { lanAddresses } from "./http/lan";

if (process.argv.includes("--production")) process.env.NODE_ENV = "production";

const port = Number(process.env.PORT ?? 2567);
/** Default: every interface (IPv4 and IPv6), so friends on the LAN can connect. HOST=127.0.0.1 keeps it local. */
const host = process.env.HOST?.trim() || undefined;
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
const wildcard = !host || host === "0.0.0.0" || host === "::";
const loopback = host === "localhost" || host === "::1" || /^127\./.test(host ?? "");
// A specific bind address (HOST=192.168.1.24) is not reachable as localhost: show that address instead.
const local = wildcard || loopback ? `http://localhost:${port}` : `http://${host!.includes(":") ? `[${host}]` : host}:${port}`;
const lines: string[] = [];
lines.push(`[halogen] arena server listening on ${host ?? "all interfaces"} port ${port} (ws + http)`);
if (clientServed) lines.push(`  This machine:  ${local}`);
else lines.push(`  Game client not built: run "npm run host" (or "npm run build") to serve it from this port.`);
const lan = wildcard ? lanAddresses() : [];
if (!wildcard && !loopback) lines.push(`  Friends on your network: open ${local}`);
if (lan.length) {
  for (const a of lan) {
    const where = clientServed ? `http://${a.address}:${port}` : `ws://${a.address}:${port} (server URL for the dev client)`;
    lines.push(`  Friends on your network: open ${where}   [${a.iface}${a.virtual ? ", virtual adapter" : ""}]`);
  }
  lines.push(`  Same Wi-Fi/LAN only. If friends can't connect, allow Node.js through Windows Firewall on Private networks`);
  lines.push(`  (and make sure the Wi-Fi network profile is "Private", not "Public").`);
} else if (!host) {
  lines.push(`  No LAN address found: connect this machine to Wi-Fi/Ethernet so others can join.`);
}
console.log(lines.join("\n"));

const shutdown = async () => {
  await server.gracefullyShutdown(false);
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
