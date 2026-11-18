import { createGameServer } from "./app";

if (process.argv.includes("--production")) process.env.NODE_ENV = "production";

const port = Number(process.env.PORT ?? 2567);
/**
 * Default: this machine only (127.0.0.1). Friends join through the public
 * Hostinger Preview link (`npm run share`), which tunnels to this port.
 */
const host = process.env.HOST?.trim() || "127.0.0.1";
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

const lines = [`[halogen] arena server listening on ${host} port ${port} (ws + http)`];
if (server.clientServed()) lines.push(`  This machine:  http://localhost:${port}`, `  Public link for friends:  npm run share  (Hostinger Preview)`);
else lines.push(`  Game client not built: run "npm run host" (or "npm run build") to serve it from this port.`);
console.log(lines.join("\n"));

const shutdown = async () => {
  await server.gracefullyShutdown(false);
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
