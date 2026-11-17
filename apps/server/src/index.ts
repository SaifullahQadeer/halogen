import { createGameServer } from "./app";

const port = Number(process.env.PORT ?? 2567);
const server = await createGameServer();
await server.listen(port);
console.log(`[halogen] arena server listening on ws://localhost:${port}`);

const shutdown = async () => {
  await server.gracefullyShutdown(false);
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
