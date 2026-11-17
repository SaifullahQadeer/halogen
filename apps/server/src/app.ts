import { LobbyRoom, Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { initPhysics } from "@halogen/shared";
import { ArenaRoom } from "./rooms/ArenaRoom";

/** Build (but don't start) the game server. Used by the entrypoint and tests. */
export const createGameServer = async () => {
  await initPhysics();
  const server = new Server({
    transport: new WebSocketTransport({ pingInterval: 5000, pingMaxRetries: 3 }),
    greet: false,
  });
  // Lobby clients receive a live, push-updated listing of arena rooms.
  server.define("lobby", LobbyRoom);
  server.define("arena", ArenaRoom).enableRealtimeListing();
  const latency = Number(process.env.HALOGEN_LATENCY ?? 0);
  if (latency > 0) server.simulateLatency(latency);
  return server;
};
